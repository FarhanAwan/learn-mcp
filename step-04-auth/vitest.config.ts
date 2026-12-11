import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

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
          // The auth tables, applied to the simulated D1 database before each test file.
          TEST_MIGRATIONS: await readD1Migrations("migrations"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    // The first request loads the MCP SDK and Better Auth into the Workers
    // runtime, which can take well over Vitest's default 5 s on a slow machine.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
