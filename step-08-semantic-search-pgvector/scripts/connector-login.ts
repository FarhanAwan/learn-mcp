// Give the connector role (sales_connector, made in migration 0006) a password in
// each tenant database's branch, and hand it to the one thing that needs it.
// Passwords are random, different for each branch, and never printed.
//
//   node scripts/connector-login.ts --env-file .env.dev --local
//       Writes the local connection strings to .env (git-ignored), which
//       `npm run dev` reads in place of the Hyperdrive configs.
//
//   node scripts/connector-login.ts --env-file .env.step-08 --hyperdrive learn-mcp-step-08
//       Creates one Hyperdrive config per tenant database at Cloudflare, with query
//       caching off, and prints their IDs. Run this one yourself, in your own
//       terminal: the requests hold database passwords. Add --dry-run to see the
//       plan first without changing anything.
//
// Why a script and not `cf hyperdrive create` with a JSON file typed by hand:
// Windows PowerShell 5.1 drops the quotes inside JSON, and this way no password is
// ever in a file, in the shell history or on the screen.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { directConnectionString, envFileArg, hostOf, tenantDatabases } from "./env-file.ts";

const ROLE = "sales_connector";
const LOCAL_KEY = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_";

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

const newPassword = () => randomBytes(32).toString("base64url");

async function main(args: string[]) {
  const databases = tenantDatabases(envFileArg(args, ".env.dev"));

  if (args.includes("--local")) {
    // Both local databases are on one branch, and a role belongs to the branch: one password.
    const password = newPassword();
    await setConnectorPassword(databases[0]!.url, password);
    const lines = databases.map((db) => `${LOCAL_KEY}${db.binding}=${connectorUrl(db.url, password)}`);
    writeFileSync(".env", `# Written by scripts/connector-login.ts for \`npm run dev\`. Git-ignored: it holds a password.\n${lines.join("\n")}\n`);
    console.log(`${ROLE} can log in, and .env now holds ${lines.length} connection strings for npm run dev.`);
    return;
  }

  const base = args[args.indexOf("--hyperdrive") + 1];
  if (!args.includes("--hyperdrive") || !base) throw new Error("Use --local, or --hyperdrive <config name>.");
  const existing = JSON.parse(cf(["hyperdrive", "list"])) as { id: string; name: string }[];
  for (const db of databases) {
    const name = db.binding === "HYPERDRIVE" ? base : `${base}-enterprise`;
    const same = existing.find((c) => c.name === name);
    // A new password would cut off a config that is already in use, so leave it alone.
    if (same) {
      console.log(`${name} already exists and was not changed.\n  ${db.binding} ID: ${same.id}`);
      continue;
    }
    console.log(`${name}: Neon host ${hostOf(db.url)}`);
    // --dry-run: show the plan, change nothing (no password set, no config created).
    if (args.includes("--dry-run")) {
      console.log(`  would create it for ${db.binding}, query caching off`);
      continue;
    }
    const password = newPassword();
    await setConnectorPassword(db.url, password);
    const origin = new URL(connectorUrl(db.url, password));
    const body = {
      name,
      origin: { scheme: "postgres", host: origin.hostname, port: 5432, database: origin.pathname.slice(1), user: ROLE, password },
      // A cache keys on the SQL and its parameters. It can't see which company is
      // set for the transaction, so it could hand one company another's rows.
      caching: { disabled: true },
    };
    const created = JSON.parse(cf(["hyperdrive", "create", "--body", JSON.stringify(body)])) as { id: string; caching?: { disabled?: boolean } };
    console.log(`  created, query caching off: ${created.caching?.disabled === true}\n  ${db.binding} ID: ${created.id}`);
  }
}

if (process.argv[1]?.endsWith("connector-login.ts")) {
  main(process.argv.slice(2)).catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
