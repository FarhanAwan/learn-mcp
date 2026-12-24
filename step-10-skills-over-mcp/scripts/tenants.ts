// What the operator scripts (tenant.ts, embed.ts) share: reading the tenants table
// in the sign-in database (D1), and running work for one company in its own
// business database as the owner role, with the company set for the transaction.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import type { Query } from "../src/db";
import { tenantDatabases, type TenantDatabase } from "./env-file.ts";

export type TenantRow = { name: string; tier: "shared" | "enterprise"; database: TenantDatabase["binding"]; status: string };

/** Run one statement on the sign-in database (D1), live or local. Values travel as parameters, never inside the SQL. */
export function d1<R>(live: boolean, sql: string, ...params: string[]): R[] {
  const id = /AUTH_DB: bindings\.d1\(\{ id: "([0-9a-f-]{36})"/.exec(readFileSync("cloudflare.config.ts", "utf8"))?.[1];
  if (!id) throw new Error("Can't find AUTH_DB's id in cloudflare.config.ts.");
  // "raw" is the one query command that also works on the local database.
  const run = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "d1", "raw", id, ...(live ? [] : ["--local"]), "--sql", sql, ...params.flatMap((p) => ["--params", p])], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`The sign-in database refused it: ${(run.stderr || run.stdout || "no output").slice(0, 600)}`);
  // Rows come as arrays, with the column names beside them.
  const [first] = JSON.parse(run.stdout) as { results: { columns: string[]; rows: unknown[][] } }[];
  if (!first) throw new Error("The sign-in database sent no result.");
  const { columns, rows } = first.results;
  return rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]])) as R);
}

export function tenantRow(live: boolean, companyId: string): TenantRow {
  const [row] = d1<TenantRow>(live, `SELECT o.name AS name, t.tier AS tier, t."database" AS "database", t.status AS status FROM tenants AS t JOIN organization AS o ON o.id = t.org_id WHERE t.org_id = ?1`, companyId);
  if (!row) throw new Error(`No company ${companyId} in the tenants table.`);
  return row;
}

export const COMPANY_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Every tenant database the env file knows, and the one this company lives in (the same rule as src/router.ts). */
export function companyDatabase(live: boolean, companyId: string) {
  if (!COMPANY_ID.test(companyId)) throw new Error("That doesn't look like a company id.");
  const databases = tenantDatabases(live ? ".env.step-10" : ".env.dev");
  const tenant = tenantRow(live, companyId);
  const mine = databases.find((db) => db.binding === tenant.database);
  if (!mine) throw new Error(`The tenants table names a database this script doesn't know: ${tenant.database}.`);
  return { tenant, databases, mine };
}

/** Run work in one transaction for one company, as the owner role. A failure undoes all of it. */
export async function inDatabase<T>(db: TenantDatabase, companyId: string, work: (client: pg.Client, query: Query) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: db.url, connectionTimeoutMillis: 15_000 });
  client.on("error", (err) => console.error(`Database connection error: ${err.message}`));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
    const result = await work(client, async (text, params) => (await client.query(text, params)).rows);
    await client.query("COMMIT");
    return result;
  } finally {
    // Closing without COMMIT undoes everything, so a failure leaves nothing half done.
    await client.end();
  }
}
