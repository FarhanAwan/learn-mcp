import { defineConfig } from "vite";

// A small test host for this computer: `npm run widgets:host`, then open
// http://localhost:8790. It shows the BUILT pages (widgets/dist/) in a locked frame,
// the way Claude and ChatGPT do. Build them first with `npm run build:widgets`.
//
// With ?live it uses the real local server (`npm run dev`) instead of samples. The
// token comes from MCP_TOKEN (scripts/local-token.mjs prints one) and is added here,
// on the way through, so the page never sees it.
export default defineConfig({
  root: import.meta.dirname,
  server: {
    port: 8790,
    strictPort: true,
    fs: { allow: ["../.."] },
    proxy: { "/mcp": { target: "http://localhost:8787", changeOrigin: true, headers: { Authorization: `Bearer ${process.env.MCP_TOKEN ?? ""}`, Origin: "http://localhost:8787" } } },
  },
});
