import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-04",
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
      // step's own namespace, learn-mcp-step-04-notes (an ID, not a secret).
      NOTES: bindings.kv({ id: "bde48261acdc41b3bbbcd28bf9f48386" }),
      // Sign-in data only (people, sessions, companies, memberships, AI-app
      // clients, signing keys): this step's own D1 database, learn-mcp-step-04-auth.
      // Its tables come from the migrations in migrations/.
      AUTH_DB: bindings.d1({ id: "5ea4c139-6e5e-407c-a3e9-289cc38364dc" }),
      // The deployed address: Better Auth's base URL and token issuer, and the
      // base of the /mcp resource every token is bound to. .dev.vars overrides it
      // with http://localhost:8787 for `npm run dev`.
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-04.farhankhanawan.workers.dev"),
      // Signs cookies and encrypts the signing keys. Set with
      // `cf workers secrets update BETTER_AUTH_SECRET` (deployed) and in .dev.vars (local).
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
