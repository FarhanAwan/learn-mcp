import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  // mode is "development" for `npm run dev`, "production" for a build or deploy, "test" for Vitest.
  worker: ({ mode }) => ({
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-07",
    // The day this step was created, in UTC. Node.js compatibility is on by default since
    // 2026-08-04, so it needs no flag (pg uses node:net and friends).
    compatibilityDate: "2026-12-17",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // Sign-in data only (people, sessions, companies, memberships, AI-app
      // clients, signing keys): this step's own D1 database, learn-mcp-step-07-auth.
      // Its tables come from the migrations in migrations/.
      AUTH_DB: bindings.d1({ id: "2e105eb4-bb1e-4535-ad0a-c99df185f967" }),
      // The deployed address: Better Auth's base URL and token issuer, and the
      // base of the /mcp resource every token is bound to. `npm run dev` uses its
      // own address (vite.config.ts fixes the port).
      BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-07.farhankhanawan.workers.dev"),
      // Signs cookies and encrypts the signing keys. Set with
      // `cf workers secrets update BETTER_AUTH_SECRET` (deployed) and in .dev.vars (local).
      BETTER_AUTH_SECRET: bindings.secret(),
      // The shared business database (every company on the shared tier), reached only
      // through Hyperdrive, which keeps a warm pool of connections to this step's
      // Neon branch (step-07) and signs in as
      // the least-privilege role sales_connector. The password lives in the
      // Hyperdrive config at Cloudflare, so this Worker holds no connection string.
      // Query caching is OFF in that config: a cache keys on the SQL and its
      // parameters, not on the company set for the transaction.
      //
      // Locally there is no pool: `npm run dev` connects straight to the
      // step-07-dev branch with the connection strings in the git-ignored .env file
      // (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<binding name>).
      HYPERDRIVE: bindings.hyperdrive({ id: "f541d3be94ad48e08d8acb176e48a6e9" }),
      // The dedicated database of the one enterprise company: another Neon project,
      // its own Hyperdrive config, the same role name with another password, and
      // caching off here too. src/router.ts decides who goes where.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "841f9861efd24a558f409e97f4946dd5" }),
      // Company settings, cached under org:<orgId>:settings (src/settings.ts). Only a
      // copy: the settings themselves are in the company's own database.
      SETTINGS_CACHE: bindings.kv({ id: "4d0bf2908b064f33aaa62136c0e1f22a" }),
    },
  }),
});
