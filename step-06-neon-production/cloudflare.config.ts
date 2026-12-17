import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  // mode is "development" for `npm run dev`, "production" for a build or deploy, "test" for Vitest.
  worker: ({ mode }) => ({
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-06",
    // The day this step was created, in UTC. Node.js compatibility is on by default since
    // 2026-08-04, so it needs no flag (pg uses node:net and friends).
    compatibilityDate: "2026-12-17",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // Sign-in data only (people, sessions, companies, memberships, AI-app
      // clients, signing keys): this step's own D1 database, learn-mcp-step-06-auth.
      // Its tables come from the migrations in migrations/.
      AUTH_DB: bindings.d1({ id: "f5a5d2e7-3c3a-4ae7-be78-ff8719aa3d54" }),
      // The deployed address: Better Auth's base URL and token issuer, and the
      // base of the /mcp resource every token is bound to. `npm run dev` uses its
      // own address (vite.config.ts fixes the port).
      BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-06.farhankhanawan.workers.dev"),
      // Signs cookies and encrypts the signing keys. Set with
      // `cf workers secrets update BETTER_AUTH_SECRET` (deployed) and in .dev.vars (local).
      BETTER_AUTH_SECRET: bindings.secret(),
      // The business database, reached only through Hyperdrive, which keeps a warm
      // pool of connections to this step's Neon branch (step-06) and signs in as
      // the least-privilege role sales_connector. The password lives in the
      // Hyperdrive config at Cloudflare, so this Worker holds no connection string.
      // Query caching is OFF in that config: a cache keys on the SQL and its
      // parameters, not on the company set for the transaction.
      //
      // Locally there is no pool: `npm run dev` connects straight to the
      // step-06-dev branch with the connection string in the git-ignored .env file
      // (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE).
      HYPERDRIVE: bindings.hyperdrive({ id: "e01b81ceadc4415d80758bacee090dee" }),
    },
  }),
});
