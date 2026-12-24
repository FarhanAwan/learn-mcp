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
// Policies and product embeddings are loaded by `npm run embed` (scripts/embed.ts).
import type { TenantDatabase } from "./env-file.ts";
import { COMPANY_ID, companyDatabase, d1, inDatabase } from "./tenants.ts";

const [target, command, argument, ...rest] = process.argv.slice(2);
const live = target === "--live";
const USAGE = "Usage: npm run tenant -- where | enterprise | seed | close <companyId>, or verify-email <email> (tenant:dev for the local databases)";

const COUNTS = `SELECT (SELECT count(*)::int FROM sales.orders WHERE org_id = $1) AS orders,
  (SELECT count(*)::int FROM sales.customers WHERE org_id = $1) AS customers,
  (SELECT count(*)::int FROM sales.company_settings WHERE org_id = $1) AS settings,
  (SELECT count(*)::int FROM sales.policy_passages WHERE org_id = $1) AS passages,
  (SELECT count(*)::int FROM sales.company_playbook WHERE org_id = $1) AS playbooks`;
type Counts = { orders: number; customers: number; settings: number; passages: number; playbooks: number };
const countIn = (db: TenantDatabase, companyId: string) => inDatabase(db, companyId, async (client) => (await client.query<Counts>(COUNTS, [companyId])).rows[0] as Counts);

async function main() {
  if ((target !== "--live" && target !== "--local") || !command || !argument || rest.length) throw new Error(USAGE);

  if (command === "verify-email") {
    const changed = d1(live, `UPDATE "user" SET emailVerified = 1 WHERE email = ?1 RETURNING id`, argument.toLowerCase());
    console.log(changed.length ? "That address is now marked as verified." : "Nobody has signed up with that address yet.");
    return;
  }

  if (!COMPANY_ID.test(argument)) throw new Error(USAGE);
  const companyId = argument;
  const { tenant, databases, mine } = companyDatabase(live, companyId);

  switch (command) {
    case "where": {
      console.log(`${tenant.name}: ${tenant.tier} tier, ${tenant.status}. The router sends it to ${tenant.database}.`);
      for (const db of databases) {
        const c = await countIn(db, companyId);
        console.log(`  ${db.binding.padEnd(22)} ${c.orders} orders, ${c.customers} customers, ${c.settings} settings rows, ${c.passages} policy passages, ${c.playbooks} playbooks`);
      }
      return;
    }
    case "enterprise": {
      if (tenant.tier === "enterprise") return console.log(`${tenant.name} is on the enterprise tier already.`);
      const c = await countIn(mine, companyId);
      // Changing the tier moves no rows. They would stay behind, unseen, in the shared database.
      if (c.orders + c.customers + c.settings + c.passages + c.playbooks > 0) throw new Error("This company already has data in the shared database. Changing its tier would leave that data behind, so nothing was changed.");
      d1(live, `UPDATE tenants SET tier = 'enterprise', "database" = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = ?1 AND tier = 'shared'`, companyId);
      return console.log(`${tenant.name} now has its own database. It takes effect on the next call.`);
    }
    case "seed": {
      const copied = await inDatabase(mine, companyId, async (client) => (await client.query<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [companyId])).rows[0]?.copied ?? 0);
      return console.log(copied ? `Copied ${copied} demo orders for ${tenant.name} into ${tenant.database}. Next: npm run embed, to load its policies.` : `${tenant.name} already has sales data; nothing copied.`);
    }
    case "close": {
      d1(live, "UPDATE tenants SET status = 'closed' WHERE org_id = ?1", companyId);
      d1(live, "DELETE FROM oauthRefreshToken WHERE referenceId = ?1", companyId);
      d1(live, "DELETE FROM oauthConsent WHERE referenceId = ?1", companyId);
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
