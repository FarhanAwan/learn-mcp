import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-05",
    // Today's date in UTC. Node.js compatibility is on by default from
    // 2026-08-04, so no nodejs_compat flag is needed (pg uses node:net and friends).
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // Sign-in data only (people, sessions, companies, memberships, AI-app
      // clients, signing keys): this step's own D1 database, learn-mcp-step-05-auth.
      // Its tables come from the migrations in migrations/.
      AUTH_DB: bindings.d1({ id: "cd26752e-13c6-4b87-be65-66febd57ef8f" }),
      // The deployed address: Better Auth's base URL and token issuer, and the
      // base of the /mcp resource every token is bound to. .dev.vars overrides it
      // with http://localhost:8787 for `npm run dev`.
      BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-05.farhankhanawan.workers.dev"),
      // Signs cookies and encrypts the signing keys. Set with
      // `cf workers secrets update BETTER_AUTH_SECRET` (deployed) and in .dev.vars (local).
      BETTER_AUTH_SECRET: bindings.secret(),
      // The business database: this step's own Neon branch (step-05). It holds a
      // password, so it is a secret: `cf workers secrets update DATABASE_URL`
      // (deployed) and .dev.vars (local, pointing at the step-05-dev branch).
      // Step 6 replaces it with Hyperdrive.
      DATABASE_URL: bindings.secret(),
    },
  },
});
