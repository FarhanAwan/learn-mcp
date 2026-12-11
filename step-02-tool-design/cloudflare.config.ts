import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-02",
    // Today's date in UTC. Node.js compatibility is on by default from
    // 2026-08-04, so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-10",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // The notes live in Workers KV, a store every copy of the Worker can read.
      // Never in the Worker's memory: the next call may reach another copy.
      // Local dev and tests use a simulated namespace; the id below is this
      // step's own namespace, learn-mcp-step-02-notes (an ID, not a secret).
      NOTES: bindings.kv({ id: "30ba65553c814122a25c727665efcff7" }),
    },
  },
});
