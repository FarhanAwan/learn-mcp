import pg from "pg";

// The one place the Worker talks to Neon. Every tool call gets its own
// connection, opened and closed inside the call: a Worker must not keep a
// connection (or anything else) in memory between requests. Step 6 puts
// Hyperdrive in front, which keeps a warm pool of connections for us.
//
// Everything the tools run is read-only, so the transaction says so: if a
// query ever tried to change data, Postgres itself would refuse it. A time
// limit stops a slow query from holding the request (and the database) up.

export type Row = Record<string, unknown>;
export type Query = <R extends Row = Row>(sql: string, params?: unknown[]) => Promise<R[]>;

export class DatabaseUnavailable extends Error {}

export async function withReadOnlyTransaction<T>(connectionString: string | undefined, work: (query: Query) => Promise<T>): Promise<T> {
  if (!connectionString) throw new DatabaseUnavailable("DATABASE_URL is not set for this Worker.");
  // Neon can take a second or two to wake up after a quiet spell.
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  // Without a listener, a connection dropped by the server would surface as an
  // unhandled error and fail the whole request. With it, it is just logged.
  // Once we hang up ourselves, the Workers socket also reports "closed" as an
  // error; that one is expected, so it stays out of the log.
  let closing = false;
  client.on("error", (err) => {
    if (!closing) console.error("Neon connection error:", err.message);
  });
  try {
    await client.connect();
  } catch (err) {
    throw new DatabaseUnavailable(`Could not connect to the sales database: ${(err as Error).message}`);
  }
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const result = await work(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    closing = true;
    await client.end().catch(() => undefined);
  }
}
