// Apply the numbered SQL files in db/migrations/ to a Neon branch, in order,
// each once, and record which ones ran (in public.schema_migrations).
//
//   node scripts/migrate.ts --env-file .env.dev             (the step-06-dev branch)
//   node scripts/migrate.ts --env-file .env.step-06         (the step-06 branch the Worker uses)
//   node scripts/migrate.ts --env-file .env.dev --status    (show what ran, change nothing)
//
// The env file holds DATABASE_URL, the branch's connection string (owner role).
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
import { directConnectionString, envFileArg, hostOf, readConnectionString } from "./env-file.ts";
import { type AppliedMigration, type MigrationFile, normalizeSql, planMigrations } from "./migration-plan.ts";

// .href: a plain string, because the Workers and Node URL types differ in this project.
export const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations/", import.meta.url).href);

// Any fixed number works: only one runner at a time may hold this lock, so two
// people (or a test run and you) can't apply the same file at once.
const LOCK_KEY = 6_06_2026;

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

// Run from the command line (not when imported by the tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = envFileArg(process.argv, ".env.dev");
  try {
    const url = readConnectionString(file, "DATABASE_URL");
    console.log(`Neon host from ${file}: ${hostOf(url)}`);
    await runMigrations(url, { statusOnly: process.argv.includes("--status") });
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}
