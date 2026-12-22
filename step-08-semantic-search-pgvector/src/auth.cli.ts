// Used only by Better Auth's CLI (`npm run auth:generate`), never by the Worker.
// The CLI can't read a D1 binding, so this builds the same auth instance, with
// the same plugins, on an empty in-memory SQLite database (Node's built-in
// node:sqlite), and the CLI writes the SQL for the tables those plugins need.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth";

export const auth = createAuth(
  {
    AUTH_DB: undefined as unknown as D1Database,
    BETTER_AUTH_URL: "http://localhost:8787",
    // Not a secret: the CLI only reads the schema and never signs anything.
    BETTER_AUTH_SECRET: "schema-generation-only-not-a-real-secret-000",
  },
  new DatabaseSync(":memory:"),
);
