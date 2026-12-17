// Give one company its own copy of the demo sales data, so a signed-in person
// in that company has sales to ask about.
//
//   node scripts/seed-company.ts --env-file .dev.vars <companyId>
//   node scripts/seed-company.ts --env-file .env.step-05 <companyId>
//
// <companyId> is the company's id from the sign-in database (the "tenant" claim
// in the person's token). Running it twice changes nothing.
import pg from "pg";
import { envFileArg, hostOf, readConnectionString } from "./env-file.ts";

const args = process.argv.slice(2);
const envFile = envFileArg(args, ".dev.vars");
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
      const { rows } = await client.query<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [companyId]);
      const copied = rows[0]?.copied ?? 0;
      console.log(copied > 0 ? `Copied ${copied} demo orders into company ${companyId}.` : `Company ${companyId} already has sales data; nothing copied.`);
    } finally {
      await client.end();
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}
