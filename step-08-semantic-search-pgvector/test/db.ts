// SQL against the test branch, for setting up data and checking it. The branch has
// two databases: "shared", and "enterprise" for the one dedicated company.
//
//   sql()             the OWNER role. On Neon it has BYPASSRLS, so it sees every
//                     company: good for arranging data, and for the query check.
//   openConnector()   the CONNECTOR role, the one the Worker uses.
import { env } from "cloudflare:workers";
import pg from "pg";
import type { Query } from "../src/db";

const testEnv = env as unknown as Env & { TEST_OWNER_URL: string; TEST_OWNER_ENTERPRISE_URL: string; TEST_OWNER_PLANTED_URL: string };
export type Which = "shared" | "enterprise";
/** The databases the owner may reach in tests: the two tenant databases, and "planted" for tests that break a policy. */
export type OwnerDatabase = Which | "planted";
const OWNER_URL = { shared: testEnv.TEST_OWNER_URL, enterprise: testEnv.TEST_OWNER_ENTERPRISE_URL, planted: testEnv.TEST_OWNER_PLANTED_URL };
export const BINDING = { shared: "HYPERDRIVE", enterprise: "HYPERDRIVE_ENTERPRISE" } as const;
/** What forTenant() needs, for tests that call it without going through /mcp. */
export const inShared = (orgId: string) => ({ orgId, database: BINDING.shared });
export const hasDatabase = Boolean(testEnv.TEST_OWNER_URL);

async function open(connectionString: string) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15_000 });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

export const openOwner = (which: OwnerDatabase = "shared") => open(OWNER_URL[which]);
export const openConnector = (which: Which = "shared") => open(env[BINDING[which]].connectionString);

export async function sql<R extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = [], which: OwnerDatabase = "shared"): Promise<R[]> {
  const client = await openOwner(which);
  try {
    return (await client.query<R>(text, params)).rows;
  } finally {
    await client.end();
  }
}

export const codeOf = (err: unknown) => (err as { code?: string }).code ?? String(err);

/** The SQLSTATE code a statement fails with, or null if it succeeds. */
export async function sqlError(text: string, params: unknown[] = []): Promise<string | null> {
  try {
    await sql(text, params);
    return null;
  } catch (err) {
    return codeOf(err);
  }
}

/** Run work in one transaction for a company on an open connection, then undo it. */
export async function inCompany<T>(client: pg.Client, orgId: string | null, work: (query: Query) => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await work(async (text, params) => (await client.query(text, params)).rows);
  } finally {
    await client.query("ROLLBACK");
  }
}

/** Run work as the owner for one company in one transaction, and KEEP it (COMMIT): for arranging test data. */
export async function asOwner<T>(orgId: string, which: OwnerDatabase, work: (query: Query) => Promise<T>): Promise<T> {
  const client = await openOwner(which);
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(async (text, params) => (await client.query(text, params)).rows);
    await client.query("COMMIT");
    return result;
  } finally {
    await client.end();
  }
}

/** Give a company its own copy of the demo sales data (the same function scripts/tenant.ts calls). */
export async function seedCompany(orgId: string, which: OwnerDatabase = "shared"): Promise<number> {
  const [row] = await sql<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [orgId], which);
  return row?.copied ?? 0;
}
