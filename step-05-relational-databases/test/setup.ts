import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Give the simulated D1 database the same tables as the real one. Applying is
// idempotent, so running it before every test file is safe.
const testEnv = env as unknown as Env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(testEnv.AUTH_DB, testEnv.TEST_MIGRATIONS);
