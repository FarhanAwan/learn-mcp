import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { forTenant, type Query } from "../src/db";
import { listOrders } from "../src/orders";
import { hasDatabase, inCompany, openConnector, openOwner } from "./db";
import { type AsCompany, routeMatrix, tableMatrix } from "./matrix";
import { call, rpc, text } from "./mcp";
import { connect, signUp } from "./oauth";
import { type Company, makeCompany, PEOPLE_TOOLS, ROUTES } from "./routes";

// The data matrix (book lesson 19.12): act as one company against every table and
// every tool, find nothing of the other company's, and prove that planted bugs
// would be caught. query-check.test.ts covers the one bug this file can't see.
describe.skipIf(!hasDatabase)("learn-mcp-step-09 data matrix", () => {
  let alpha: Company;
  let beta: Company;
  let alphaToken: string;
  let betaToken: string;
  let connection: pg.Client;

  beforeAll(async () => {
    const [a, b] = await Promise.all([signUp("Alpha"), signUp("Beta")]);
    [alpha, beta] = await Promise.all([makeCompany(a.personalOrgId, "ONLY-ALPHA", "2024", 2), makeCompany(b.personalOrgId, "ONLY-BETA", "2023", 3)]);
    [alphaToken, betaToken] = await Promise.all([connect(a, alpha.orgId), connect(b, beta.orgId)]);
    connection = await openConnector();
  });
  afterAll(async () => {
    await connection?.end();
  });

  // One connection for both companies and for no company, in turn, the way a pooled
  // connection is reused: a company left over from the last transaction would show.
  const onOneConnection: AsCompany = (orgId, work) => inCompany(connection, orgId, work);

  it("every table, as each company and as nobody", { timeout: 180_000 }, async () => {
    expect(await tableMatrix(onOneConnection, alpha, beta)).toEqual([]);
    expect(await tableMatrix(onOneConnection, beta, alpha)).toEqual([]);
  });

  it("covers every tool that reads or writes business data", async () => {
    const tools = (await rpc("tools/list", {}, undefined, alphaToken)).result?.tools?.map((t) => t.name) ?? [];
    // The people tools read the sign-in database (D1), not Neon: test/tenancy/ covers them.
    expect([...new Set(ROUTES.map((r) => r.tool)), ...PEOPLE_TOOLS].sort()).toEqual([...tools].sort());
  });

  it("every tool, called through /mcp with each company's own token", { timeout: 180_000 }, async () => {
    const through = (token: string) => async (route: (typeof ROUTES)[number], me: Company) => {
      const result = await call(route.tool, route.args(me), token);
      if (result.isError) throw new Error(text(result));
      return result;
    };
    expect(await routeMatrix(through(alphaToken), ROUTES, alpha, beta)).toEqual([]);
    expect(await routeMatrix(through(betaToken), ROUTES, beta, alpha)).toEqual([]);
  });

  it("gives the same not-found for another company's customer and product as for ones that don't exist", async () => {
    const order = (customer: string, product: string) => call("create_order", { customer, items: [{ product, quantity: 1 }] }, alphaToken);
    const theirs = await order("ONLY-BETA Shop", "ONLY-ALPHA Product");
    const nobody = await order("NOBODY-AT-ALL Shop", "ONLY-ALPHA Product");
    expect(theirs.isError && nobody.isError).toBe(true);
    expect(text(theirs).replace("ONLY-BETA Shop", "X")).toBe(text(nobody).replace("NOBODY-AT-ALL Shop", "X"));
    const theirProduct = await order("ONLY-ALPHA Shop", "ONLY-BETA Product");
    const noProduct = await order("ONLY-ALPHA Shop", "NOTHING Product");
    expect(text(theirProduct).replace("ONLY-BETA Product", "X")).toBe(text(noProduct).replace("NOTHING Product", "X"));
    // Searching for them: an empty list, the same as for a name nobody has. The answer
    // repeats the caller's own filters (for the table's Next button), so those are set aside.
    const search = async (customer: string) => {
      const { filters, ...found } = (await call("list_orders", { customer }, alphaToken)).structuredContent as { filters: unknown };
      expect(filters).toEqual({ customer, limit: 20 });
      return found;
    };
    expect(await search("ONLY-BETA Shop")).toEqual(await search("NOBODY-AT-ALL Shop"));
  });

  it("keeps many calls at the same time apart", async () => {
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) => call("list_orders", { product: "only" }, i % 2 ? betaToken : alphaToken).then((r) => ({ i, body: JSON.stringify(r) }))),
    );
    for (const { i, body } of answers) {
      expect(body).toContain(i % 2 ? "ONLY-BETA" : "ONLY-ALPHA");
      expect(body).not.toContain(i % 2 ? "ONLY-ALPHA" : "ONLY-BETA");
    }
  });

  describe("planted bugs", () => {
    it("bug 1, a policy whose WITH CHECK is true: the table matrix catches it", { timeout: 180_000 }, async () => {
      // Everything happens inside one transaction of the owner that is rolled back,
      // so the broken policy never exists for anybody else. And it happens in the
      // "planted" database, because changing a policy locks the table until then.
      const [a, b] = await Promise.all([makeCompany(alpha.orgId, "ONLY-ALPHA", "2024", 2, "planted"), makeCompany(beta.orgId, "ONLY-BETA", "2023", 3, "planted")]);
      const owner = await openOwner("planted");
      try {
        await owner.query("BEGIN");
        const inside: AsCompany = async (orgId, work) => {
          await owner.query("SAVEPOINT one_check");
          try {
            await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgId ?? ""]);
            await owner.query("SET LOCAL ROLE sales_connector");
            return await work(async (sqlText, params) => (await owner.query(sqlText, params)).rows);
          } finally {
            await owner.query("ROLLBACK TO SAVEPOINT one_check");
          }
        };
        // First the same harness with the real policy, so a catch below means the bug and not the harness.
        expect(await tableMatrix(inside, a, b)).toEqual([]);
        await owner.query("ALTER POLICY company_rows_only ON sales.customers WITH CHECK (true)");
        const problems = await tableMatrix(inside, a, b);
        expect(problems).toEqual([
          expect.stringContaining("sales.customers: inserting a row for another company is refused"),
          // Not refused by the policy any more, only by a clash of ids the two companies happen to share.
          expect.stringContaining('sales.customers: handing my rows to another company is refused (got {"refused":"23505"})'),
          expect.stringContaining("sales.customers: with no company set, a write is refused"),
        ]);
      } finally {
        await owner.query("ROLLBACK");
        await owner.end();
      }
    });

    it("bug 2, a query outside forTenant: the route matrix catches it", async () => {
      const bare: Query = async (sqlText, params) => (await connection.query(sqlText, params)).rows;
      // create_order fails outright here; the reads come back empty, which is why the
      // matrix also checks that a company's own rows ARE there.
      const problems = await routeMatrix((route, me) => route.run(bare, me), ROUTES, alpha, beta);
      expect(problems).toHaveLength(ROUTES.length);
      expect(problems.join("\n")).not.toContain("shows another company's rows");
    });

    it("bug 3, a query with no org_id filter: the matrix can NOT catch it, because row-level security hides the rows", async () => {
      const forgetful = {
        tool: "planted",
        args: () => ({}),
        shows: (c: Company) => c.mark,
        run: (query: Query) => query("SELECT name FROM sales.customers ORDER BY name"),
      };
      expect(await routeMatrix((route, me) => forTenant(me, (query) => route.run(query, me)), [forgetful], alpha, beta)).toEqual([]);
    });
  });

  it("forTenant is read-only unless the tool says it writes, and refuses an empty company", async () => {
    const write = (query: Query) => query("UPDATE sales.customers SET city = city WHERE org_id = $1", [alpha.orgId]);
    await expect(forTenant(alpha, write)).rejects.toMatchObject({ code: "25006" });
    await expect(forTenant(alpha, write, { write: true })).resolves.toEqual([]);
    await expect(forTenant({ ...alpha, orgId: "" }, (query) => listOrders(query, "", {}, 1))).rejects.toThrow("company");
  });
});
