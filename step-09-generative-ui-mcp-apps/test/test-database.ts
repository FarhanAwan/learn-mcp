// Runs in Node (the Vitest config and global setup), never in the Worker.
//
// The tests use a real Postgres: the Neon branch step-09-test, whose connection
// string is TEST_DATABASE_URL in the git-ignored .env.test. A mock can't tell
// us that a SQL statement is wrong; a real database can.
//
// Every test run WIPES that branch's sales and staging schemas and rebuilds
// them from the migrations. So the run must own the branch, and these checks
// make sure it does before anything is dropped.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";
import { databaseOnSameBranch, enterpriseOnSameBranch, type TenantDatabase } from "../scripts/env-file.ts";
import { ensureDatabase, migrateTenantDatabases, runMigrations } from "../scripts/migrate.ts";

function valueFrom(file: string, key: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const value = parseEnv(readFileSync(file, "utf8"))[key]?.trim();
  return value && /^postgres(ql)?:\/\//.test(value) ? value : undefined;
}

/** The test branch's connection string, or undefined if .env.test isn't filled in yet. */
export function testDatabaseUrl(): string | undefined {
  return process.env.TEST_DATABASE_URL || valueFrom(".env.test", "TEST_DATABASE_URL");
}

// A Neon host looks like ep-name-123456(-pooler).region.aws.neon.tech; the
// first part (without -pooler) names the branch's compute endpoint.
const endpointOf = (url: string) => (new URL(url).hostname.split(".")[0] ?? "").replace(/-pooler$/, "");

// Named after the step: an earlier step's test branch carries another marker, so a wrongly
// pasted connection string is refused instead of wiped.
const MARKER = "public.owned_by_step_09_tests";

/**
 * The connector's password on the test branch. Worked out from the owner's secret,
 * so the Vitest config and the global setup agree on it and no file has to hold it.
 */
export const testConnectorPassword = (ownerUrl: string) => createHash("sha256").update(`connector:${new URL(ownerUrl).password}`).digest("base64url");

/** Wipe and rebuild both databases on the test branch. Refuses if it looks like any other branch. */
export async function resetTestDatabases(url: string): Promise<void> {
  for (const [file, key] of [
    [".env.dev", "DATABASE_URL"],
    [".env.step-09", "DATABASE_URL"],
    [".env.step-09", "ENTERPRISE_DATABASE_URL"],
  ] as const) {
    const other = valueFrom(file, key);
    if (other && endpointOf(other) === endpointOf(url)) {
      throw new Error(`TEST_DATABASE_URL points at the same Neon branch as ${key} in ${file}. Tests wipe their branch: use the step-09-test branch.`);
    }
  }
  // The shared database is checked first, so nothing is created on a branch that isn't ours.
  await wipe(url);
  await ensureDatabase(url, "enterprise");
  await wipe(enterpriseOnSameBranch(url));
  // A third database, only for tests that break a policy on purpose. Changing a
  // policy locks its whole table until the transaction ends, and other test files
  // reading that table in the shared database would wait past the 5-second limit.
  await ensureDatabase(url, "planted");
  await wipe(databaseOnSameBranch(url, "planted"));
  await runMigrations(databaseOnSameBranch(url, "planted"), { log: () => undefined });

  // Every migration on both fresh databases, then a second run that must do nothing.
  const databases: TenantDatabase[] = [
    { binding: "HYPERDRIVE", url, derived: false },
    { binding: "HYPERDRIVE_ENTERPRISE", url: enterpriseOnSameBranch(url), derived: true },
  ];
  const log = () => undefined;
  const first = Object.values(await migrateTenantDatabases(databases, { log }));
  const second = Object.values(await migrateTenantDatabases(databases, { log }));
  if (first.length !== 2 || first.some((a) => a.length === 0) || JSON.stringify(first[0]) !== JSON.stringify(first[1]) || second.some((a) => a.length !== 0)) {
    throw new Error("Migration runner check failed: expected every file in both databases on the first run, and nothing on the second.");
  }
  await letOwnerActAsConnector(url);
}

/**
 * Let the owner SET ROLE to the connector (two test files do), once, before any test.
 * Role membership is shared by every database on the branch, so a test that grants it
 * inside an open transaction makes the same GRANT in any other test file wait until
 * that transaction ends, even in another database. Test branch only.
 */
async function letOwnerActAsConnector(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  await client.connect();
  try {
    await client.query("GRANT sales_connector TO CURRENT_USER WITH SET TRUE");
  } finally {
    await client.end();
  }
}

async function wipe(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  client.on("error", (err) => console.error("Test database connection error:", err.message));
  await client.connect();
  try {
    const { rows } = await client.query<{ marker: string | null; data: boolean }>(
      `SELECT to_regclass('${MARKER}')::text AS marker,
              EXISTS (SELECT 1 FROM pg_namespace WHERE nspname IN ('sales', 'staging')) AS data`,
    );
    const state = rows[0];
    if (!state?.marker && state?.data) {
      throw new Error("The test branch already has sales data but no test-run marker, so it may not be the test branch. Refusing to wipe it.");
    }
    // Mark the database as ours (first run), then wipe what the migrations build.
    await client.query(`CREATE TABLE IF NOT EXISTS ${MARKER} (note text)`);
    await client.query("DROP SCHEMA IF EXISTS sales CASCADE");
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE");
    await client.query("DROP TABLE IF EXISTS public.schema_migrations");
  } finally {
    await client.end();
  }
}
