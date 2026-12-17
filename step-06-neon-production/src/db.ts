import { env } from "cloudflare:workers";
import pg from "pg";

// The one place the Worker talks to Neon, and the only way in is forTenant().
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
 * `ctx.orgId` must be the company from the verified token (src/tenant.ts), never
 * anything from tool input. The transaction is READ ONLY unless the tool says it
 * writes, so a query that shouldn't change data can't.
 */
export async function forTenant<T>(ctx: { readonly orgId: string }, work: (query: Query) => Promise<T>, options: { write?: boolean } = {}): Promise<T> {
  if (!ctx.orgId) throw new Error("forTenant needs the caller's company.");
  // Neon can take a second or two to wake up after a quiet spell.
  const client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: 10_000 });
  // Without a listener, a connection dropped by the server would surface as an
  // unhandled error and fail the whole request. With it, it is just logged.
  // Once we hang up ourselves, the Workers socket also reports "closed" as an
  // error; that one is expected, so it stays out of the log.
  let closing = false;
  client.on("error", (err) => {
    if (!closing) console.error("Database connection error:", errorCode(err));
  });
  try {
    await client.connect();
  } catch (err) {
    throw new DatabaseUnavailable("Could not connect to the sales database.", { cause: err });
  }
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
 * What we may log about a database error: its code (for example 42501), never its
 * message. Postgres puts values from the row or the query into some messages.
 */
export function errorCode(err: unknown): string {
  const source = err instanceof Error && err.cause !== undefined ? err.cause : err;
  const code = (source as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return source instanceof Error ? source.name : "unknown";
}
