// SQL against the test branch, for setting up data and checking it.
//
//   sql()             the OWNER role. On Neon it has BYPASSRLS, so it sees every
//                     company: good for arranging data, and for the query check.
//   openConnector()   the CONNECTOR role, the one the Worker uses.
import { env } from "cloudflare:workers";
import pg from "pg";
import type { Query } from "../src/db";

const testEnv = env as unknown as Env & { TEST_OWNER_URL: string };
export const hasDatabase = Boolean(testEnv.TEST_OWNER_URL);

async function open(connectionString: string) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15_000 });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

export const openOwner = () => open(testEnv.TEST_OWNER_URL);
export const openConnector = () => open(env.HYPERDRIVE.connectionString);

export async function sql<R extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<R[]> {
  const client = await openOwner();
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

/** Give a company its own copy of the demo sales data (the same function scripts/seed-company.ts calls). */
export async function seedCompany(orgId: string): Promise<number> {
  const [row] = await sql<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [orgId]);
  return row?.copied ?? 0;
}
