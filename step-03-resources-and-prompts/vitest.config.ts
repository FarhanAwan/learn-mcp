import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime, using the same cloudflare.config.ts
// as `npm run dev` and `npm run deploy` (`config: true` finds it in this folder).
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
  test: {
    // The first request loads the MCP SDK into the Workers runtime, which can
    // take well over Vitest's default 5 s on a slow or busy machine (once 27 s here).
    testTimeout: 60_000,
  },
});
