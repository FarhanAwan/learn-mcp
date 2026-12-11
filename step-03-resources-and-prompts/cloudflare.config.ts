import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-03",
    // Today's date in UTC. Node.js compatibility is on by default from
    // 2026-08-04, so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // The notes live in Workers KV, a store every copy of the Worker can read.
      // Never in the Worker's memory: the next call may reach another copy.
      // Local dev and tests use a simulated namespace; the id below is this
      // step's own namespace, learn-mcp-step-03-notes (an ID, not a secret).
      NOTES: bindings.kv({ id: "b89707722fc84eeb83db90af9a4dadec" }),
    },
  },
});
