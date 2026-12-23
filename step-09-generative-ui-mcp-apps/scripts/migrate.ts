// Apply the numbered SQL files in db/migrations/ to EVERY tenant database, in
// order, each once, and record in each database which ones ran there
// (public.schema_migrations). The shared database and each dedicated one get the
// same files, so they can't drift apart.
//
//   node scripts/migrate.ts --env-file .env.dev             (local work)
//   node scripts/migrate.ts --env-file .env.step-09         (the databases the deployed Worker uses)
//   node scripts/migrate.ts --env-file .env.dev --status    (show what ran, change nothing)
//
// The env file holds the owner role's connection strings (see env-file.ts).
// All databases are checked before any is changed, so a changed or missing file
// stops the run with nothing half done. If a migration itself fails, the run stops
// there: fix it and run again, and each database carries on from where it was.
// Row-level security is forced on every business table (0007), for this role too.
// Changing a table needs no company, but a migration that reads or changes ROWS must
// set one first: SELECT set_config('app.tenant_id', '<company>', true);
//
// Each file runs inside its own transaction: if any statement fails, the whole
// file is undone and nothing is recorded, so you can fix it and run again.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { directConnectionString, envFileArg, hostOf, type TenantDatabase, tenantDatabases } from "./env-file.ts";
import { type AppliedMigration, type MigrationFile, normalizeSql, planMigrations } from "./migration-plan.ts";

// .href: a plain string, because the Workers and Node URL types differ in this project.
export const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations/", import.meta.url).href);

// Any fixed number works: only one runner at a time may hold this lock, so two
// people (or a test run and you) can't apply the same file at once.
const LOCK_KEY = 8_08_2026;

export function readMigrationFiles(dir = MIGRATIONS_DIR): MigrationFile[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => {
      const sql = normalizeSql(readFileSync(dir + name, "utf8"));
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}

export async function runMigrations(connectionString: string, options: { statusOnly?: boolean; log?: (line: string) => void } = {}) {
  const log = options.log ?? console.log;
  const client = new pg.Client({ connectionString: directConnectionString(connectionString), connectionTimeoutMillis: 15_000 });
  // A dropped connection is reported here instead of crashing Node.
  client.on("error", (err) => log(`Database connection error: ${err.message}`));
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query<AppliedMigration>("SELECT name, checksum FROM public.schema_migrations ORDER BY name");
    const files = readMigrationFiles();
    const plan = planMigrations(files, rows);
    if (plan.problems.length) throw new Error(`Refusing to migrate:\n- ${plan.problems.join("\n- ")}`);

    log(`${rows.length} migration(s) already ran; ${plan.toApply.length} to apply.`);
    if (options.statusOnly) {
      for (const f of files) log(`  ${rows.some((r) => r.name === f.name) ? "ran    " : "pending"}  ${f.name}`);
      return { applied: [] as string[] };
    }
    const applied: string[] = [];
    for (const file of plan.toApply) {
      try {
        await client.query("BEGIN");
        await client.query(file.sql);
        await client.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [file.name, file.checksum]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`${file.name} failed and was rolled back: ${(err as Error).message}`);
      }
      applied.push(file.name);
      log(`  applied ${file.name}`);
    }
    return { applied };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}

/** Make a database on this branch if it isn't there yet (only for local work and tests). */
export async function ensureDatabase(branchUrl: string, name: "enterprise" | "planted"): Promise<void> {
  const client = new pg.Client({ connectionString: directConnectionString(branchUrl), connectionTimeoutMillis: 15_000 });
  client.on("error", (err) => console.error(`Database connection error: ${err.message}`));
  await client.connect();
  try {
    const { rows } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!rows.length) await client.query(`CREATE DATABASE ${name}`);
  } finally {
    await client.end();
  }
}

export async function migrateTenantDatabases(databases: TenantDatabase[], options: { statusOnly?: boolean; log?: (line: string) => void } = {}) {
  const log = options.log ?? console.log;
  const shared = databases[0];
  for (const db of databases) if (db.derived && shared) await ensureDatabase(shared.url, "enterprise");
  // First look at all of them. runMigrations() throws here if any is out of step.
  if (!options.statusOnly) for (const db of databases) await runMigrations(db.url, { statusOnly: true, log: () => undefined });
  const applied: Record<string, string[]> = {};
  for (const db of databases) {
    log(`\n${db.binding} (${hostOf(db.url)}${new URL(db.url).pathname})`);
    applied[db.binding] = (await runMigrations(db.url, options)).applied;
  }
  return applied;
}

// Run from the command line (not when imported by the tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await migrateTenantDatabases(tenantDatabases(envFileArg(process.argv, ".env.dev")), { statusOnly: process.argv.includes("--status") });
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}
