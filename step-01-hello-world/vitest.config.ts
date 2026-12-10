import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime, using the same wrangler config
// as `npm run dev` and `npm run deploy`.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    // The first request loads the MCP SDK into the Workers runtime, which can
    // take a little over Vitest's default 5 s on a slower machine.
    testTimeout: 20_000,
  },
});
