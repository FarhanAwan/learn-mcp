import pg from "pg";
import { databaseFor } from "./router";
import type { TenantContext } from "./tenant";

// The one place the Worker talks to Neon, and the only way in is forTenant().
//
// Which database that is depends on the company, and the router decides it
// (src/router.ts): the shared one, or a company's own. Everything below is the
// same for both, row-level security included.
//
// The connection goes through Hyperdrive. Opening a Postgres connection takes
// several trips to the database; Hyperdrive keeps a pool of open ones near Neon
// and lends one out for each transaction. So this code still opens and closes a
// "connection" in every tool call (a Worker keeps nothing between requests), but
// what it opens is a cheap one to Hyperdrive.
//
// A pooled connection is used by one company after another. So the company is
// set for ONE TRANSACTION only: the third argument (true) of set_config means
// "forget this at COMMIT or ROLLBACK". With false it would stay on the connection
// for the next company's call.

export type Row = Record<string, unknown>;
export type Query = <R extends Row = Row>(sql: string, params?: unknown[]) => Promise<R[]>;

/** We could not reach the database; nothing was read or written. */
export class DatabaseUnavailable extends Error {}
/** The connection broke while saving, so we can't tell whether the write went through. */
export class OutcomeUnknown extends Error {}

/**
 * Run one tool call's queries for one company, in one transaction.
 *
 * `ctx` must be the request's tenant context (src/tenant.ts), never anything built
 * from tool input. The transaction is READ ONLY unless the tool says it
 * writes, so a query that shouldn't change data can't. `onDatabase` is told the
 * name of the database that was used, for the log.
 */
export async function forTenant<T>(
  ctx: Pick<TenantContext, "orgId" | "database">,
  work: (query: Query) => Promise<T>,
  options: { write?: boolean; onDatabase?: (name: string) => void } = {},
): Promise<T> {
  if (!ctx.orgId) throw new Error("forTenant needs the caller's company.");
  const database = databaseFor(ctx);
  options.onDatabase?.(database.name);
  let closing = false;
  const client = await connect(database.connectionString, () => closing);
  try {
    await client.query(options.write ? "BEGIN" : "BEGIN READ ONLY");
    // The company travels as a parameter. The time limit stops a slow query from
    // holding the request, and a pooled connection, for long.
    await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', '5000', true)", [ctx.orgId]);
    const result = await work(async (sql, params) => (await client.query(sql, params)).rows);
    try {
      await client.query("COMMIT");
    } catch (err) {
      // Postgres may have saved the write and only the answer got lost.
      if (options.write) throw new OutcomeUnknown("The connection failed while saving.", { cause: err });
      throw err;
    }
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    closing = true;
    await client.end().catch(() => undefined);
  }
}

/**
 * Open a connection, trying a second time if the first attempt fails. Nothing has
 * been sent yet at that point, so trying again can't run a query twice. Neon can
 * take a second or two to wake up, and now and then drops a connection while it
 * is being opened.
 */
async function connect(connectionString: string, closing: () => boolean): Promise<pg.Client> {
  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
    // Without a listener, a connection dropped by the server would surface as an
    // unhandled error and fail the whole request. With it, it is just logged.
    // Once we hang up ourselves, the Workers socket also reports "closed" as an
    // error; that one is expected, so it stays out of the log.
    client.on("error", (err) => {
      if (!closing()) console.error("Database connection error:", errorCode(err));
    });
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => undefined);
      if (attempt >= 2) throw new DatabaseUnavailable("Could not connect to the sales database.", { cause: err });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

/**
 * What we may log about a database error: its code (for example 42501), never its
 * message. Postgres puts values from the row or the query into some messages.
 */
export function errorCode(err: unknown): string {
  const source = err instanceof Error && err.cause !== undefined ? err.cause : err;
  const code = (source as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return source instanceof Error ? source.name : "unknown";
}
