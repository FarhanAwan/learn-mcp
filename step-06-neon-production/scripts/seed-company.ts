// Give one company its own copy of the demo sales data, so a signed-in person
// in that company has sales to ask about.
//
//   node scripts/seed-company.ts --env-file .env.dev <companyId>
//   node scripts/seed-company.ts --env-file .env.step-06 <companyId>
//
// <companyId> is the company's id from the sign-in database (the "tenant" claim
// in the person's token). Running it twice changes nothing.
//
// Row-level security is forced, so the owner's scripts work for one company at a
// time too: the company is set for this transaction, and sales.copy_demo_company
// switches to 'demo' only while it reads (migration 0008).
import pg from "pg";
import { envFileArg, hostOf, readConnectionString } from "./env-file.ts";

const args = process.argv.slice(2);
const envFile = envFileArg(args, ".env.dev");
const companyId = args.filter((a, i) => a !== "--env-file" && args[i - 1] !== "--env-file")[0];

if (!companyId || !/^[A-Za-z0-9_-]{8,64}$/.test(companyId)) {
  console.error("Usage: node scripts/seed-company.ts --env-file <file> <companyId>");
  process.exitCode = 2;
} else {
  try {
    const url = readConnectionString(envFile, "DATABASE_URL");
    console.log(`Neon host from ${envFile}: ${hostOf(url)}`);
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
    client.on("error", (err) => console.error(`Database connection error: ${err.message}`));
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
      const { rows } = await client.query<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [companyId]);
      await client.query("COMMIT");
      const copied = rows[0]?.copied ?? 0;
      console.log(copied > 0 ? `Copied ${copied} demo orders into company ${companyId}.` : `Company ${companyId} already has sales data; nothing copied.`);
    } finally {
      // Closing without COMMIT undoes everything, so a failure leaves no half copy.
      await client.end();
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}
