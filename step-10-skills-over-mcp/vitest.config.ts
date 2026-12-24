import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { builtinModules } from "node:module";
import { defineConfig } from "vitest/config";
import { connectorUrl } from "./scripts/connector-login.ts";
import { databaseOnSameBranch, enterpriseOnSameBranch } from "./scripts/env-file.ts";
import { testConnectorPassword, testDatabaseUrl } from "./test/test-database.ts";

// The Neon test branch (from .env.test), never the dev or step-10 branch that
// .env.dev and .env.step-10 point at. Empty means "skip the database tests".
const ownerUrl = testDatabaseUrl() ?? "";
// The Worker under test signs in as sales_connector, as it does when deployed, so
// the tests run under the same rights and the same policies.
const NONE = "postgres://none:none@localhost:5432/none";
const hyperdrive = ownerUrl ? connectorUrl(ownerUrl, testConnectorPassword(ownerUrl)) : NONE;
// The dedicated company's database: a second database on the test branch.
const enterpriseOwnerUrl = ownerUrl ? enterpriseOnSameBranch(ownerUrl) : "";
const hyperdriveEnterprise = ownerUrl ? connectorUrl(enterpriseOwnerUrl, testConnectorPassword(ownerUrl)) : NONE;

// Run the tests inside the Workers runtime, using the same cloudflare.config.ts
// as `npm run dev` and `npm run deploy` (`config: true` finds it in this folder).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      // No remote bindings: the tests never call Workers AI or anything else at
      // Cloudflare, so they need no network for it and no cf login. The Worker
      // under test embeds with the offline test embedder (EMBEDDER is "test" in
      // mode "test", see cloudflare.config.ts).
      remoteBindings: false,
      miniflare: {
        hyperdrives: { HYPERDRIVE: hyperdrive, HYPERDRIVE_ENTERPRISE: hyperdriveEnterprise },
        bindings: {
          // The tests talk to the Worker as http://localhost, so tokens are issued
          // for http://localhost/mcp (Better Auth allows http only on loopback).
          BETTER_AUTH_URL: "http://localhost",
          // A fixed value used only inside the test runtime; never deployed.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          // For the tests themselves (arranging and checking data), never for the Worker's code.
          TEST_OWNER_URL: ownerUrl,
          TEST_OWNER_ENTERPRISE_URL: enterpriseOwnerUrl,
          // Only for the planted-bug test that changes a policy (test/test-database.ts says why).
          TEST_OWNER_PLANTED_URL: ownerUrl ? databaseOnSameBranch(ownerUrl, "planted") : "",
          // The auth tables, applied to the simulated D1 database before each test file.
          TEST_MIGRATIONS: await readD1Migrations("migrations"),
        },
      },
    })),
  ],
  test: {
    // The widget tests have their own config (vitest.widgets.config.ts).
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    // pg is a CommonJS package whose files require() each other; the test runtime
    // can't load it file by file, so Vite bundles it first (a known issue of the
    // Workers Vitest plugin: "Module resolution" in its docs). The deployed Worker
    // is bundled anyway, so this changes nothing outside the tests.
    // Node's built-in modules (net, dns, ...) and cloudflare:sockets stay outside
    // the bundle: the Workers runtime provides them.
    deps: {
      optimizer: {
        ssr: { enabled: true, include: ["pg"], rolldownOptions: { external: [...builtinModules, /^node:/, /^cloudflare:/] } },
      },
    },
    // Rebuilds the test branch from db/migrations once per run (test/test-database.ts).
    globalSetup: ["./test/global-setup.ts"],
    // The first request loads the MCP SDK and Better Auth into the Workers
    // runtime, and Neon may need a moment to wake up: allow well over Vitest's 5 s.
    testTimeout: 60_000,
    // All test files share one small Neon compute (the free plan's), which now
    // holds two databases. With every file at once, a query now and then waits
    // past the server's 5-second limit (error 57014) and a test fails for no
    // reason of its own. Four files at a time keeps the suite reliable.
    maxWorkers: 4,
    // (The bigger cause was a lock: see the "planted" database in test/test-database.ts.)
    hookTimeout: 120_000,
  },
});
