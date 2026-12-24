import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  // mode is "development" for `npm run dev`, "production" for a build or deploy, "test" for Vitest.
  worker: ({ mode }) => ({
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-10",
    // The day this step was created, in UTC. Node.js compatibility is on by default since
    // 2026-08-04, so it needs no flag (pg uses node:net and friends).
    // The newest date the installed local runtime knows (the step was made on 2026-12-23), so tests and live follow the same rules.
    compatibilityDate: "2026-12-21",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // Sign-in data only (people, sessions, companies, memberships, AI-app
      // clients, signing keys): this step's own D1 database, learn-mcp-step-10-auth.
      // Its tables come from the migrations in migrations/.
      AUTH_DB: bindings.d1({ id: "1a335caf-3c26-4a7b-9034-becc4cf26499" }),
      // The deployed address: Better Auth's base URL and token issuer, and the
      // base of the /mcp resource every token is bound to. `npm run dev` uses its
      // own address (vite.config.ts fixes the port).
      BETTER_AUTH_URL: bindings.text(mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-10.farhankhanawan.workers.dev"),
      // Signs cookies and encrypts the signing keys. Set with
      // `cf workers secrets update BETTER_AUTH_SECRET` (deployed) and in .dev.vars (local).
      BETTER_AUTH_SECRET: bindings.secret(),
      // The shared business database (every company on the shared tier), reached only
      // through Hyperdrive, which keeps a warm pool of connections to this step's
      // Neon branch (step-10) and signs in as
      // the least-privilege role sales_connector. The password lives in the
      // Hyperdrive config at Cloudflare, so this Worker holds no connection string.
      // Query caching is OFF in that config: a cache keys on the SQL and its
      // parameters, not on the company set for the transaction.
      //
      // Locally there is no pool: `npm run dev` connects straight to the
      // step-10-dev branch with the connection strings in the git-ignored .env file
      // (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<binding name>).
      HYPERDRIVE: bindings.hyperdrive({ id: "f4b43fee709b41038663a9468049e741" }),
      // The dedicated database of the one enterprise company: another Neon project,
      // its own Hyperdrive config, the same role name with another password, and
      // caching off here too. src/router.ts decides who goes where.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "32162994c5454ef497a7c4c3ff653ea5" }),
      // Company settings, cached under org:<orgId>:settings (src/settings.ts). Only a
      // copy: the settings themselves are in the company's own database.
      SETTINGS_CACHE: bindings.kv({ id: "0670f1a151fa43ae96c63e2dac21c611" }),
      // Workers AI, for embeddings: the bge-m3 model turns a passage or a question
      // into 1,024 numbers (src/embed.ts). No API key is needed in the Worker.
      // There is no local copy of the model, so `npm run dev` must be told to
      // call the real one (remote: true; it uses your cf login). The tests turn
      // every remote binding off again in vitest.config.ts.
      AI: bindings.ai({ dev: { remote: true } }),
      // Which embedder the Worker uses. "test" is a small offline embedder for the
      // tests (Vitest runs in mode "test"), so they need no network and no login.
      // Everywhere else the real model.
      EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
    },
  }),
});
