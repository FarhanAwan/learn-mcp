import { beforeAll, describe, expect, it } from "vitest";
import { codeOf, hasDatabase, inCompany, openConnector as openConnectorIn, openOwner as openOwnerIn, seedCompany as seedCompanyIn, sql as sqlIn } from "./db";
import { ALL_TABLES } from "./matrix";

// The rights and rules themselves, read back from the database's own catalog. A
// table, view or function added later is checked too: nothing here is a fixed list
// except the tables we expect to find.
const OURS = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'";
const COMPANY = "(org_id = current_setting('app.tenant_id'::text, true))";

// Run on both databases. The dedicated one has the same roles and policies as the
// shared one: if the router ever sent the wrong company there, it would see nothing.
describe.skipIf(!hasDatabase).each(["shared", "enterprise"] as const)("learn-mcp-step-07 roles and policies, %s database", (which) => {
  const openConnector = () => openConnectorIn(which);
  const openOwner = () => openOwnerIn(which);
  const seedCompany = (orgId: string) => seedCompanyIn(orgId, which);
  const sql = <R extends Record<string, unknown>>(text: string, params: unknown[] = []) => sqlIn<R>(text, params, which);

  it("the Worker signs in as sales_connector, which can't bypass row-level security", async () => {
    const client = await openConnector();
    try {
      const { rows } = await client.query<Record<string, unknown>>(
        "SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user",
      );
      expect(rows).toEqual([{ rolname: "sales_connector", rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false }]);
    } finally {
      await client.end();
    }
    // Nor through a role it belongs to: it belongs to none.
    expect(await sql("SELECT roleid::regrole::text AS member_of FROM pg_auth_members WHERE member = 'sales_connector'::regrole")).toEqual([]);
  });

  it("row-level security is enabled and forced on every table in sales and staging", async () => {
    const rows = await sql<{ name: string; enabled: boolean; forced: boolean }>(
      `SELECT c.oid::regclass::text AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
       FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('sales', 'staging') AND c.relkind IN ('r', 'p')`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual([...ALL_TABLES].sort());
    expect(rows.filter((r) => !r.enabled || !r.forced)).toEqual([]);
  });

  it("each table has exactly one policy, for every role, with the company in USING and WITH CHECK", async () => {
    // Policies add up with OR, so one extra generous policy would open a table.
    const rows = await sql<{ name: string }>(
      "SELECT schemaname || '.' || tablename AS name, permissive, roles::text AS roles, cmd, qual, with_check FROM pg_policies ORDER BY 1",
    );
    expect(rows).toEqual([...ALL_TABLES].sort().map((name) => ({ name, permissive: "PERMISSIVE", roles: "{public}", cmd: "ALL", qual: COMPANY, with_check: COMPANY })));
  });

  it("every primary key, unique rule and foreign key includes the company", async () => {
    // Keys don't go through policies: a key without org_id would answer "already exists" about another company's row.
    const rows = await sql(
      `SELECT conrelid::regclass::text AS name, conname FROM pg_constraint AS con JOIN pg_namespace AS n ON n.oid = con.connamespace
       WHERE n.nspname IN ('sales', 'staging') AND contype IN ('p', 'u', 'f')
         AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = conrelid AND attnum = ANY (conkey) AND attname = 'org_id')`,
    );
    expect(rows).toEqual([]);
  });

  it("the connector has read and write rights on rows, and nothing more", async () => {
    const rights = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
    const rows = await sql<{ name: string; rights: string[] }>(
      `SELECT t.name, array(SELECT r FROM unnest($2::text[]) AS r WHERE has_table_privilege('sales_connector', t.name, r)) AS rights FROM unnest($1::text[]) AS t(name)`,
      [[...ALL_TABLES, "public.schema_migrations"], rights],
    );
    for (const { name, rights } of rows) {
      const wanted = name === "public.schema_migrations" ? [] : name === "staging.flat_sales" ? ["SELECT"] : name === "sales.company_settings" ? ["SELECT", "INSERT", "UPDATE"] : ["SELECT", "INSERT", "UPDATE", "DELETE"];
      expect(rights, name).toEqual(wanted);
    }
  });

  it("neither role may TRUNCATE a business table (row-level security doesn't apply to it)", async () => {
    const rows = await sql("SELECT r, t FROM unnest($1::text[]) AS t, unnest(array['sales_connector', current_user::text]) AS r WHERE has_table_privilege(r, t, 'TRUNCATE')", [[...ALL_TABLES]]);
    expect(rows).toEqual([]);
  });

  it("the connector can't change the schema, the policies or its own rights", async () => {
    const client = await openConnector();
    try {
      for (const statement of [
        "CREATE TABLE sales.extra (id int)",
        "CREATE TABLE public.extra (id int)",
        "ALTER TABLE sales.orders ADD COLUMN extra int",
        "ALTER TABLE sales.orders DISABLE ROW LEVEL SECURITY",
        "DROP POLICY company_rows_only ON sales.orders",
        "CREATE POLICY open_up ON sales.orders USING (true)",
        "DROP TABLE sales.order_items",
        "TRUNCATE sales.order_items",
        "ALTER ROLE sales_connector BYPASSRLS",
        "SELECT sales.copy_demo_company('someone-else')",
        "INSERT INTO staging.flat_sales (org_id, row_no) VALUES ('x', 1)",
      ]) {
        const code = await client.query(statement).then(() => "it worked", codeOf);
        expect(code, statement).toBe("42501");
      }
    } finally {
      await client.end();
    }
  });

  it("the connector can reach no SECURITY DEFINER function, view or materialized view that skips the policies", async () => {
    const functions = await sql(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
       WHERE p.prosecdef AND ${OURS} AND has_schema_privilege('sales_connector', n.oid, 'USAGE') AND has_function_privilege('sales_connector', p.oid, 'EXECUTE')`,
    );
    expect(functions).toEqual([]);
    const views = await sql(
      `SELECT c.oid::regclass::text AS name FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
       WHERE ${OURS} AND has_schema_privilege('sales_connector', n.oid, 'USAGE') AND has_table_privilege('sales_connector', c.oid, 'SELECT')
         AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce(c.reloptions @> array['security_invoker=true'] OR c.reloptions @> array['security_invoker=on'], false)))`,
    );
    expect(views).toEqual([]);
  });

  describe("the seed function under row-level security", () => {
    const target = `seed-${crypto.randomUUID().slice(0, 8)}`;
    beforeAll(async () => {
      expect(await seedCompany(target)).toBe(255);
    });

    it("works for a role that can't bypass the policies, one company at a time", async () => {
      // Neon's owner role has BYPASSRLS, so its success proves little. Lend the function
      // to the connector inside a transaction that is rolled back.
      const owner = await openOwner();
      const fresh = `seed-${crypto.randomUUID().slice(0, 8)}`;
      try {
        await owner.query("BEGIN");
        await owner.query("GRANT sales_connector TO CURRENT_USER WITH SET TRUE");
        await owner.query("GRANT EXECUTE ON FUNCTION sales.copy_demo_company(text) TO sales_connector");
        await owner.query("GRANT INSERT ON staging.flat_sales TO sales_connector");
        await owner.query("SET LOCAL ROLE sales_connector");
        const { rows } = await owner.query<{ copied: number }>("SELECT sales.copy_demo_company($1) AS copied", [fresh]);
        expect(rows[0]?.copied).toBe(255);
      } finally {
        await owner.query("ROLLBACK");
        await owner.end();
      }
    });

    it("copies nothing the second time", async () => {
      expect(await seedCompany(target)).toBe(0);
    });
  });

  it("a company left over on a reused connection is gone after COMMIT", async () => {
    const client = await openConnector();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
      expect((await client.query("SELECT 1 FROM sales.orders LIMIT 1")).rows).toHaveLength(1);
      await client.query("COMMIT");
      expect(await inCompany(client, null, (query) => query("SELECT 1 FROM sales.orders LIMIT 1"))).toEqual([]);
    } finally {
      await client.end();
    }
  });
});
