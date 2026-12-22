import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// `cf dev` and `cf build` build the Worker with Cloudflare's Vite plugin, which
// reads cloudflare.config.ts. The port is fixed because BETTER_AUTH_URL in
// cloudflare.config.ts names it, and tokens are issued for exactly that address.
export default defineConfig({
  plugins: [cloudflare()],
  server: { port: 8787, strictPort: true },
});
