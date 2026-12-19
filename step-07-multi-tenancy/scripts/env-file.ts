// Read one connection string from a git-ignored env file (KEY=value lines),
// such as .env.dev or .env.step-07. The value is never printed: only its host.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export function readConnectionString(file: string, key: string): string {
  if (!existsSync(file)) throw new Error(`${file} doesn't exist. See .dev.vars.example for what goes in it.`);
  const value = parseEnv(readFileSync(file, "utf8"))[key]?.trim();
  if (!value || /paste|replace/i.test(value)) throw new Error(`${key} in ${file} is empty or still the placeholder. Paste the Neon connection string there.`);
  if (!/^postgres(ql)?:\/\//.test(value)) throw new Error(`${key} in ${file} doesn't start with postgresql:// (is it a Neon connection string?).`);
  return value;
}

/** The host name only, safe to print: it says which Neon branch (endpoint) we talk to, not the password. */
export function hostOf(connectionString: string): string {
  return new URL(connectionString).hostname;
}

/**
 * Neon gives each branch two addresses: a direct one, and a pooled one whose
 * first part ends in "-pooler". The Worker can use either, but migrations need
 * the direct one: the pool may hand each statement to a different connection,
 * and then the runner's "only one at a time" lock would not hold.
 */
export function directConnectionString(connectionString: string): string {
  const url = new URL(connectionString);
  url.hostname = url.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  return url.href;
}

/** Read --env-file <file> from the command line, or a default. */
export function envFileArg(argv: string[], fallback: string): string {
  const i = argv.indexOf("--env-file");
  return i >= 0 && argv[i + 1] ? (argv[i + 1] as string) : fallback;
}

/** One tenant database: the Worker's binding name for it, and the owner's connection string. */
export type TenantDatabase = { binding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE"; url: string; derived: boolean };

/** For local work and tests: a second database called "enterprise" on the same Neon branch plays the dedicated company's. */
export function enterpriseOnSameBranch(sharedUrl: string): string {
  return databaseOnSameBranch(sharedUrl, "enterprise");
}

/** Another database on the same Neon branch (same host, same roles). */
export function databaseOnSameBranch(sharedUrl: string, name: string): string {
  const url = new URL(directConnectionString(sharedUrl));
  url.pathname = `/${name}`;
  return url.href;
}

/**
 * Every tenant database an env file knows, the shared one first.
 *
 * The live file (.env.step-07) names both, because the dedicated one is another
 * Neon project. .env.dev names one, and the other is worked out from it.
 */
export function tenantDatabases(file: string): TenantDatabase[] {
  const shared = readConnectionString(file, "DATABASE_URL");
  const named = "ENTERPRISE_DATABASE_URL" in parseEnv(readFileSync(file, "utf8"));
  if (!named && file !== ".env.dev") throw new Error(`${file} must name the dedicated database too (ENTERPRISE_DATABASE_URL).`);
  const enterprise = named ? readConnectionString(file, "ENTERPRISE_DATABASE_URL") : enterpriseOnSameBranch(shared);
  if (named && new URL(directConnectionString(enterprise)).hostname === new URL(directConnectionString(shared)).hostname) {
    throw new Error(`Both connection strings in ${file} point at the same Neon branch. The dedicated company needs its own database.`);
  }
  return [
    { binding: "HYPERDRIVE", url: shared, derived: false },
    { binding: "HYPERDRIVE_ENTERPRISE", url: enterprise, derived: !named },
  ];
}
