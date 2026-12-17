import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { builtinModules } from "node:module";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./test/test-database.ts";

// Run the tests inside the Workers runtime, using the same cloudflare.config.ts
// as `npm run dev` and `npm run deploy` (`config: true` finds it in this folder).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          // The tests talk to the Worker as http://localhost, so tokens are issued
          // for http://localhost/mcp (Better Auth allows http only on loopback).
          BETTER_AUTH_URL: "http://localhost",
          // A fixed value used only inside the test runtime; never deployed.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          // The Neon test branch (from .env.test), never the dev or step-05 branch
          // that .dev.vars and .env.step-05 point at. Empty means "skip the database tests".
          DATABASE_URL: testDatabaseUrl() ?? "",
          // The auth tables, applied to the simulated D1 database before each test file.
          TEST_MIGRATIONS: await readD1Migrations("migrations"),
        },
      },
    })),
  ],
  test: {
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
    hookTimeout: 120_000,
  },
});
