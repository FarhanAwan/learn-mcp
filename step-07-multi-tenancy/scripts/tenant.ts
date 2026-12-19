// The operator's tool for the tenants themselves. No MCP tool can do any of this:
// only the person who runs the server changes a company's tier, closes it, or says
// that an email address really belongs to somebody.
//
//   npm run tenant:dev -- <command> ...     the local databases
//   npm run tenant     -- <command> ...     the deployed server's databases
//
//   where <companyId>          which database the company uses, and how many of its
//                              rows each tenant database really holds
//   enterprise <companyId>     give a company its own database (it must have no data yet)
//   seed <companyId>           copy the demo sales data into the company's database
//   verify-email <email>       mark an address as verified, after you checked it yourself
//   close <companyId>          refuse every call and every new token from now on
//
// <companyId> is the company's id in the sign-in database (the token's "tenant" claim).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { tenantDatabases, type TenantDatabase } from "./env-file.ts";

const [target, command, argument, ...rest] = process.argv.slice(2);
const live = target === "--live";
const USAGE = "Usage: npm run tenant -- where | enterprise | seed | close <companyId>, or verify-email <email> (tenant:dev for the local databases)";

type TenantRow = { name: string; tier: "shared" | "enterprise"; database: TenantDatabase["binding"]; status: string };

/** Run one statement on the sign-in database (D1). Values travel as parameters, never inside the SQL. */
function d1<R>(sql: string, ...params: string[]): R[] {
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

function tenantRow(companyId: string): TenantRow {
  const [row] = d1<TenantRow>(`SELECT o.name AS name, t.tier AS tier, t."database" AS "database", t.status AS status FROM tenants AS t JOIN organization AS o ON o.id = t.org_id WHERE t.org_id = ?1`, companyId);
  if (!row) throw new Error(`No company ${companyId} in the tenants table.`);
  return row;
}

/** Run work in one transaction for one company, as the owner role. */
async function inDatabase<T>(db: TenantDatabase, companyId: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: db.url, connectionTimeoutMillis: 15_000 });
  client.on("error", (err) => console.error(`Database connection error: ${err.message}`));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } finally {
    // Closing without COMMIT undoes everything, so a failure leaves nothing half done.
    await client.end();
  }
}

const COUNTS = `SELECT (SELECT count(*)::int FROM sales.orders WHERE org_id = $1) AS orders,
  (SELECT count(*)::int FROM sales.customers WHERE org_id = $1) AS customers,
  (SELECT count(*)::int FROM sales.company_settings WHERE org_id = $1) AS settings`;
type Counts = { orders: number; customers: number; settings: number };
const countIn = (db: TenantDatabase, companyId: string) => inDatabase(db, companyId, async (client) => (await client.query<Counts>(COUNTS, [companyId])).rows[0] as Counts);

async function main() {
  if ((target !== "--live" && target !== "--local") || !command || !argument || rest.length) throw new Error(USAGE);

  if (command === "verify-email") {
    const changed = d1(`UPDATE "user" SET emailVerified = 1 WHERE email = ?1 RETURNING id`, argument.toLowerCase());
    console.log(changed.length ? "That address is now marked as verified." : "Nobody has signed up with that address yet.");
    return;
  }

  if (!/^[A-Za-z0-9_-]{8,64}$/.test(argument)) throw new Error(USAGE);
  const companyId = argument;
  const databases = tenantDatabases(live ? ".env.step-07" : ".env.dev");
  const tenant = tenantRow(companyId);
  const mine = databases.find((db) => db.binding === tenant.database);
  if (!mine) throw new Error(`The tenants table names a database this script doesn't know: ${tenant.database}.`);

  switch (command) {
    case "where": {
      console.log(`${tenant.name}: ${tenant.tier} tier, ${tenant.status}. The router sends it to ${tenant.database}.`);
      for (const db of databases) {
        const c = await countIn(db, companyId);
        console.log(`  ${db.binding.padEnd(22)} ${c.orders} orders, ${c.customers} customers, ${c.settings} settings rows`);
      }
      return;
    }
    case "enterprise": {
      if (tenant.tier === "enterprise") return console.log(`${tenant.name} is on the enterprise tier already.`);
      const c = await countIn(mine, companyId);
      // Changing the tier moves no rows. They would stay behind, unseen, in the shared database.
      if (c.orders + c.customers + c.settings > 0) throw new Error("This company already has data in the shared database. Changing its tier would leave that data behind, so nothing was changed.");
      d1(`UPDATE tenants SET tier = 'enterprise', "database" = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = ?1 AND tier = 'shared'`, companyId);
      return console.log(`${tenant.name} now has its own database. It takes effect on the next call.`);
    }
    case "seed": {
      const copied = await inDatabase(mine, companyId, async (client) => (await client.query<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [companyId])).rows[0]?.copied ?? 0);
      return console.log(copied ? `Copied ${copied} demo orders for ${tenant.name} into ${tenant.database}.` : `${tenant.name} already has sales data; nothing copied.`);
    }
    case "close": {
      d1("UPDATE tenants SET status = 'closed' WHERE org_id = ?1", companyId);
      d1("DELETE FROM oauthRefreshToken WHERE referenceId = ?1", companyId);
      d1("DELETE FROM oauthConsent WHERE referenceId = ?1", companyId);
      return console.log(`${tenant.name} is closed. Its next call and every token refresh are refused. Its sales data was not deleted.`);
    }
    default:
      throw new Error(USAGE);
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
