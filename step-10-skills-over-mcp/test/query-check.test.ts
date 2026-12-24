import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { forTenant, type Query } from "../src/db";
import { hasDatabase, inCompany, openOwner } from "./db";
import { routeMatrix } from "./matrix";
import { type Company, labelOf, makeCompany, type Route, ROUTES } from "./routes";

// The query check. Row-level security hides a query that forgot its company
// filter, so the data matrix can't see that bug. Here every tool's queries run as
// the OWNER of the test branch, whose role skips row-level security: now only the
// query's own filter keeps the companies apart, and a missing one shows.

/** Business tables a statement reads or writes without comparing their org_id. */
export function unfilteredTables(sqlText: string): string[] {
  const found: string[] = [];
  for (const match of sqlText.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+((?:sales|staging)\.\w+)(?:\s+AS\s+(\w+))?/gi)) {
    const [, table, alias] = match;
    const column = alias ? `\\b${alias}\\.org_id` : "(?<![.\\w])org_id";
    if (!new RegExp(`${column}\\s*=|=\\s*${column}`).test(sqlText)) found.push(alias ? `${table} AS ${alias}` : (table as string));
  }
  return found;
}

describe.skipIf(!hasDatabase)("learn-mcp-step-10 query check", () => {
  let alpha: Company;
  let beta: Company;
  let owner: pg.Client;

  beforeAll(async () => {
    const id = () => crypto.randomUUID().slice(0, 12);
    [alpha, beta] = await Promise.all([makeCompany(`query-a-${id()}`, "ONLY-ALPHA", "2024", 2), makeCompany(`query-b-${id()}`, "ONLY-BETA", "2023", 3)]);
    owner = await openOwner();
  });
  afterAll(async () => {
    await owner?.end();
  });

  const asOwner = (route: Route, me: Company, seen?: string[]) =>
    inCompany(owner, me.orgId, (query) => {
      const recording: Query = (sqlText, params) => {
        seen?.push(sqlText);
        return query(sqlText, params);
      };
      return route.run(recording, me);
    });

  it("runs as a role that really skips row-level security", async () => {
    // Without this, the checks below would pass for the wrong reason.
    const rows = await inCompany(owner, alpha.orgId, (query) => query<{ n: number }>("SELECT count(DISTINCT org_id)::int AS n FROM sales.customers"));
    expect(rows[0]?.n).toBeGreaterThan(1);
  });

  it("every tool's own filters keep the companies apart, with no policy to help", { timeout: 180_000 }, async () => {
    expect(await routeMatrix((route, me) => asOwner(route, me), ROUTES, alpha, beta)).toEqual([]);
    expect(await routeMatrix((route, me) => asOwner(route, me), ROUTES, beta, alpha)).toEqual([]);
  });

  it("every read gives exactly the same answer with and without row-level security", { timeout: 180_000 }, async () => {
    // Catches a leak that names nobody, such as a total that also counts another company's rows.
    for (const route of ROUTES.filter((r) => !r.writes)) {
      expect(await asOwner(route, alpha), labelOf(route, alpha)).toEqual(await forTenant(alpha, (query) => route.run(query, alpha)));
    }
  });

  it("every statement compares org_id for every business table it touches", async () => {
    const statements: string[] = [];
    for (const route of ROUTES) await asOwner(route, alpha, statements);
    expect(statements.length).toBeGreaterThan(ROUTES.length);
    expect(statements.flatMap((s) => unfilteredTables(s).map((t) => `${t} in: ${s.trim().slice(0, 80)}`))).toEqual([]);
  });

  it("planted bug 3, a query with no org_id filter: caught here, though the data matrix can't see it", async () => {
    const statement = "SELECT name FROM sales.customers ORDER BY name";
    const forgetful: Route = { tool: "planted", args: () => ({}), shows: (c) => c.mark, run: (query) => query(statement) };
    expect(await routeMatrix((route, me) => asOwner(route, me), [forgetful], alpha, beta)).toEqual(["planted {}: shows another company's rows"]);
    expect(unfilteredTables(statement)).toEqual(["sales.customers"]);
    // A join is the easy place to forget: one table filtered, the other not.
    expect(unfilteredTables("SELECT 1 FROM sales.orders AS o JOIN sales.customers AS cu ON cu.customer_id = o.customer_id WHERE o.org_id = $1")).toEqual(["sales.customers AS cu"]);
  });
});
