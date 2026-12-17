// Give the connector role (sales_connector, made in migration 0006) a password
// on one Neon branch, and hand that password to the one thing that needs it.
// The password is random, and is never printed.
//
//   node scripts/connector-login.ts --env-file .env.dev --local
//       Writes the local connection string to .env (git-ignored), which
//       `npm run dev` reads in place of a Hyperdrive config.
//
//   node scripts/connector-login.ts --env-file .env.step-06 --hyperdrive learn-mcp-step-06
//       Creates the Hyperdrive config at Cloudflare, with query caching off, and
//       prints its ID. Run this one yourself, in your own terminal: the request
//       holds a database password.
//
// Why a script and not `cf hyperdrive create --body ...` typed by hand: Windows
// PowerShell 5.1 drops the quotes inside JSON, and this way the password is never
// in a file, in the shell history or on the screen.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { directConnectionString, envFileArg, hostOf, readConnectionString } from "./env-file.ts";

const ROLE = "sales_connector";
const LOCAL_KEY = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

/** Set the role's password and switch LOGIN on. Refuses a role that could skip row-level security. */
export async function setConnectorPassword(ownerUrl: string, password: string): Promise<void> {
  // ALTER ROLE can't take a parameter, so the password becomes part of the SQL: allow only safe characters.
  if (!/^[A-Za-z0-9_-]{32,}$/.test(password)) throw new Error("The connector password must be 32 or more letters, digits, - or _.");
  const client = new pg.Client({ connectionString: directConnectionString(ownerUrl), connectionTimeoutMillis: 15_000 });
  client.on("error", (err) => console.error(`Database connection error: ${err.message}`));
  await client.connect();
  try {
    const { rows } = await client.query<{ rolbypassrls: boolean }>("SELECT rolbypassrls FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (!rows[0]) throw new Error(`The role ${ROLE} doesn't exist on this branch yet. Run the migrations first.`);
    if (rows[0].rolbypassrls) throw new Error(`The role ${ROLE} has BYPASSRLS, so every policy would be skipped. Refusing to let it log in.`);
    await client.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${password}'`);
  } finally {
    await client.end();
  }
}

/** The connector's connection string: same branch and database as the owner's, direct host, other role. */
export function connectorUrl(ownerUrl: string, password: string): string {
  const url = new URL(directConnectionString(ownerUrl));
  url.username = ROLE;
  url.password = password;
  url.search = "?sslmode=require";
  return url.href;
}

function cf(args: string[]): string {
  const run = spawnSync(process.execPath, ["node_modules/cf/bin/cf", ...args], { encoding: "utf8" });
  if (run.status !== 0) {
    // Show the reason, but never the request we sent.
    throw new Error(`cf ${args.slice(0, 2).join(" ")} failed: ${(run.stderr || run.stdout || "no output").replace(/"password"\s*:\s*"[^"]*"/g, '"password":"(hidden)"').slice(0, 1500)}`);
  }
  return run.stdout;
}

async function main(args: string[]) {
  const envFile = envFileArg(args, ".env.dev");
  const ownerUrl = readConnectionString(envFile, "DATABASE_URL");
  console.log(`Neon host from ${envFile}: ${hostOf(ownerUrl)}`);
  const password = randomBytes(32).toString("base64url");

  if (args.includes("--local")) {
    await setConnectorPassword(ownerUrl, password);
    writeFileSync(".env", `# Written by scripts/connector-login.ts for \`npm run dev\`. Git-ignored: it holds a password.\n${LOCAL_KEY}=${connectorUrl(ownerUrl, password)}\n`);
    console.log(`${ROLE} can log in, and .env now holds its connection string for npm run dev.`);
    return;
  }

  const name = args[args.indexOf("--hyperdrive") + 1];
  if (!args.includes("--hyperdrive") || !name) throw new Error("Use --local, or --hyperdrive <config name>.");
  // Check first: a new password would cut off a config that is already in use.
  const existing = JSON.parse(cf(["hyperdrive", "list"])) as { id: string; name: string }[];
  const same = existing.find((c) => c.name === name);
  if (same) throw new Error(`A Hyperdrive config called ${name} already exists (ID ${same.id}). Nothing was changed.`);

  await setConnectorPassword(ownerUrl, password);
  const origin = new URL(connectorUrl(ownerUrl, password));
  const body = {
    name,
    origin: { scheme: "postgres", host: origin.hostname, port: 5432, database: origin.pathname.slice(1), user: ROLE, password },
    // A cache keys on the SQL and its parameters. It can't see which company is
    // set for the transaction, so it could hand one company another's rows.
    caching: { disabled: true },
  };
  const created = JSON.parse(cf(["hyperdrive", "create", "--body", JSON.stringify(body)])) as { id: string; caching?: { disabled?: boolean } };
  console.log(`Hyperdrive config ${name} created.\nID: ${created.id}\nQuery caching off: ${created.caching?.disabled === true}`);
}

if (process.argv[1]?.endsWith("connector-login.ts")) {
  main(process.argv.slice(2)).catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
