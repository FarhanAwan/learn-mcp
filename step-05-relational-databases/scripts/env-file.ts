// Read one connection string from a git-ignored env file (KEY=value lines),
// such as .dev.vars or .env.step-05. The value is never printed: only its host.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export function readConnectionString(file: string, key: string): string {
  if (!existsSync(file)) throw new Error(`${file} doesn't exist. Copy .dev.vars.example and paste in the connection string.`);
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
