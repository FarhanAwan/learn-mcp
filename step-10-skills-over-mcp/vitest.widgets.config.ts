import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The widget tests: the real React screens in a simulated page, talking to the MCP
// Apps SDK's own host side. No database and no Worker, so they take seconds and can
// run beside `npm run test:server`.
export default defineConfig({
  plugins: [react()],
  test: { include: ["widgets/test/**/*.test.{ts,tsx}"], environment: "happy-dom" },
});
