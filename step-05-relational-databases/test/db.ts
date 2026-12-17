// Direct SQL against the test branch, for setting up and checking data. Runs in
// the Workers test runtime with the owner role, so it CAN write: only tests use it.
import { env } from "cloudflare:workers";
import pg from "pg";

export const hasDatabase = Boolean(env.DATABASE_URL);

export async function sql<R extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<R[]> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 15_000 });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query<R>(text, params)).rows;
  } finally {
    await client.end();
  }
}

/** The SQLSTATE code a statement fails with, or null if it succeeds. */
export async function sqlError(text: string, params: unknown[] = []): Promise<string | null> {
  try {
    await sql(text, params);
    return null;
  } catch (err) {
    return (err as { code?: string }).code ?? "unknown";
  }
}

/** Give a company its own copy of the demo sales data (the same function scripts/seed-company.ts calls). */
export async function seedCompany(orgId: string): Promise<number> {
  const [row] = await sql<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [orgId]);
  return row?.copied ?? 0;
}
