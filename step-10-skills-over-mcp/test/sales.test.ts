import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { hasDatabase, inShared, seedCompany, sql, sqlError } from "./db";
import { call, rpc, text, type ToolResult } from "./mcp";
import { addMember, connect, signUp, type Person } from "./oauth";

// The demo data, as written by scripts/make-flat-sales.ts (see 0001's header).
const DEMO_ORDERS = 255;
const DEMO_FLAT_ROWS = 606;
const DEMO_TOTAL = 4_902_040;

type Rows = Record<string, string | number | null>[];
const rowsOf = (result: ToolResult) => (result.structuredContent as { rows: Rows }).rows;
const total = (rows: Rows, key = "revenue") => Math.round(rows.reduce((s, r) => s + Number(r[key]), 0) * 100) / 100;

describe.skipIf(!hasDatabase)("learn-mcp-step-10 sales tools", () => {
  let alice: Person;
  let aliceToken: string;

  beforeAll(async () => {
    // Alice runs her own company, with a copy of the demo data.
    alice = await signUp("Alice");
    expect(await seedCompany(alice.personalOrgId)).toBe(DEMO_ORDERS);
    // A customer renamed in Alice's copy only (the other tests check it never leaks).
    await sql("UPDATE sales.customers SET name = 'Alice Only Shop' WHERE org_id = $1 AND email = 'mtm@example.com'", [alice.personalOrgId]);
    aliceToken = await connect(alice, alice.personalOrgId);
  });

  it("offers every tool, with the right ones marked as writes", async () => {
    const reply = await rpc("tools/list", {}, undefined, aliceToken);
    const tools = reply.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_playbook",
      "get_company_settings",
      "get_order",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "open_order_form",
      "remove_member",
      "search_sales_policy",
      "update_company_playbook",
      "update_company_settings",
    ]);
    const writes = ["add_policy_document", "create_order", "invite_member", "remove_member", "update_company_playbook", "update_company_settings"];
    for (const tool of tools) expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writes.includes(tool.name));
  });

  it("ran every migration once, in order, on the fresh test branch", async () => {
    const rows = await sql<{ name: string }>("SELECT name FROM public.schema_migrations ORDER BY name");
    expect(rows.map((r) => r.name)).toEqual([
      "0001_staging_flat_sales.sql",
      "0002_first_normal_form.sql",
      "0003_second_normal_form.sql",
      "0004_third_normal_form.sql",
      "0005_new_product_and_copy_function.sql",
      "0006_connector_role.sql",
      "0007_row_level_security.sql",
      "0008_copy_demo_one_company_at_a_time.sql",
      "0009_order_paging_index.sql",
      "0010_company_settings.sql",
      "0011_search_by_meaning.sql",
      "0012_vector_indexes.sql",
      "0013_company_playbook.sql",
    ]);
  });

  it("describes the tables with keys that include the company", async () => {
    const result = await call("describe_schema", {}, aliceToken);
    expect(result.isError).toBeFalsy();
    const tables = (result.structuredContent as { tables: { table: string; rowsInYourCompany: number; primaryKey: string; foreignKeys: string[] }[] }).tables;
    expect(tables.map((t) => t.table)).toEqual(["sales.customers", "sales.categories", "sales.products", "sales.orders", "sales.order_items", "sales.policy_documents", "sales.policy_passages", "staging.flat_sales"]);
    const orders = tables.find((t) => t.table === "sales.orders");
    expect(orders?.primaryKey).toBe("PRIMARY KEY (org_id, order_id)");
    expect(orders?.foreignKeys).toEqual(["FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers(org_id, customer_id)"]);
    expect(orders?.rowsInYourCompany).toBe(DEMO_ORDERS);
    expect(tables.find((t) => t.table === "staging.flat_sales")?.rowsInYourCompany).toBe(DEMO_FLAT_ROWS);
    // The design only: no sales rows in the answer.
    expect(text(result)).not.toContain("Alice Only Shop");
  });

  it("answers all ten questions without an error", async () => {
    const names = ["monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city", "average_order_value", "repeat_customers", "inactive_customers", "unsold_products", "price_changes"];
    const results = await Promise.all(names.map((question) => call("answer_business_question", { question }, aliceToken)));
    results.forEach((r, i) => expect(r.isError, `${names[i]}: ${text(r)}`).toBeFalsy());
  });

  it("gives the same total revenue four ways, matching the flat sheet added up by hand", async () => {
    const [monthly, byCategory, byCustomer, byCity] = await Promise.all([
      call("answer_business_question", { question: "monthly_revenue" }, aliceToken),
      call("answer_business_question", { question: "revenue_by_category" }, aliceToken),
      call("answer_business_question", { question: "best_customers", limit: 50 }, aliceToken),
      call("answer_business_question", { question: "revenue_by_city" }, aliceToken),
    ]);
    // An independent check that doesn't use the normalized tables at all: split
    // the flat sheet's lists here in TypeScript and add up price times quantity.
    const flat = await sql<{ unit_price: string; quantity: string }>("SELECT unit_price, quantity FROM staging.flat_sales WHERE org_id = $1", [alice.personalOrgId]);
    let paisa = 0;
    for (const row of flat) {
      const prices = row.unit_price.split(";");
      const quantities = row.quantity.split(";");
      prices.forEach((p, i) => (paisa += Math.round(Number(p) * 100) * Number(quantities[i])));
    }
    expect(paisa / 100).toBe(DEMO_TOTAL);
    for (const result of [monthly, byCategory, byCustomer, byCity]) expect(total(rowsOf(result))).toBe(DEMO_TOTAL);
    expect(rowsOf(monthly)).toHaveLength(12);
  });

  it("keeps one row and one city per customer (Fresh Basket moved to Rawalpindi)", async () => {
    const rows = rowsOf(await call("answer_business_question", { question: "best_customers", limit: 50 }, aliceToken));
    const fresh = rows.filter((r) => r.customer === "Fresh Basket");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.city).toBe("Rawalpindi");
  });

  it("filters by a custom period, and finds customers who went quiet", async () => {
    const november = rowsOf(await call("answer_business_question", { question: "monthly_revenue", period: "custom", from: "2026-11-01", to: "2026-11-30" }, aliceToken));
    expect(november.map((r) => r.month)).toEqual(["2026-11"]);
    const quiet = rowsOf(await call("answer_business_question", { question: "inactive_customers", period: "custom", from: "2026-06-01", to: "2026-11-30" }, aliceToken));
    expect(quiet.map((r) => r.customer)).toEqual(["Quick Mart"]);
    expect(String(quiet[0]?.last_order)).toMatch(/^2026-05-/);
  });

  it("shows a product that was never sold, and the price kept on each order line", async () => {
    const unsold = rowsOf(await call("answer_business_question", { question: "unsold_products" }, aliceToken));
    expect(unsold).toEqual([expect.objectContaining({ product: "Olive Oil 1L", last_sold: null })]);
    const prices = rowsOf(await call("answer_business_question", { question: "price_changes" }, aliceToken));
    const basmati = prices.find((r) => r.product === "Basmati Rice 5kg");
    expect(basmati).toMatchObject({ lowest_price: 2450, highest_price: 2650, list_price_now: 2650 });
  });

  it("returns clear, recoverable errors for a bad period", async () => {
    const missing = await call("answer_business_question", { question: "monthly_revenue", period: "custom" }, aliceToken);
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("from");
    const backwards = await call("answer_business_question", { question: "monthly_revenue", period: "custom", from: "2026-11-30", to: "2026-11-01" }, aliceToken);
    expect(backwards.isError).toBe(true);
    expect(text(backwards)).toContain("Swap");
  });

  it("refuses a question or date outside the schema, and never accepts SQL", async () => {
    for (const args of [{ question: "SELECT * FROM sales.customers" }, { question: "monthly_revenue", period: "custom", from: "2026-02-31", to: "2026-03-01" }, { question: "top_products", limit: 500 }]) {
      const reply = await rpc("tools/call", { name: "answer_business_question", arguments: args }, "answer_business_question", aliceToken);
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(args)).toBe(true);
      expect(JSON.stringify(reply)).not.toContain("Fresh Basket");
    }
  });

  it("compares the flat sheet with the normalized tables for each anomaly", async () => {
    const cities = await call("compare_designs", { topic: "customer_cities" }, aliceToken);
    expect(text(cities)).toMatch(/Fresh Basket: the flat sheet shows 2 cities \(Lahore on \d+ rows, Rawalpindi on \d+ rows\); customers stores one city, Rawalpindi/);

    const revenue = await call("compare_designs", { topic: "revenue_by_customer" }, aliceToken);
    const diffs = (revenue.structuredContent as { differences: string[] }).differences.join("\n");
    expect(diffs).toContain("Fresh Basket is split into 2 rows");
    expect(diffs).toContain("6 flat rows hold a list of products");
    expect(diffs).toContain("vs normalized PKR 4,902,040.00");

    const catalog = await call("compare_designs", { topic: "product_catalog" }, aliceToken);
    expect(text(catalog)).toContain("Olive Oil 1L is in the catalog but was never sold");
    expect(text(catalog)).toContain("Saffron 1g was sold on only one order line");

    const monthly = await call("compare_designs", { topic: "monthly_revenue" }, aliceToken);
    expect(text(monthly)).toContain("flat is short by");
  });
});

describe.skipIf(!hasDatabase)("learn-mcp-step-10 tenant isolation", () => {
  let alice: Person;
  let bob: Person;
  let aliceToken: string;
  let bobToken: string;
  let carolToken: string;
  let emptyToken: string;

  beforeAll(async () => {
    const [a, b, carol, erin] = await Promise.all([signUp("Iso-Alice"), signUp("Iso-Bob"), signUp("Iso-Carol"), signUp("Iso-Erin")]);
    alice = a;
    bob = b;
    await addMember(alice.personalOrgId, carol.userId, "member");
    await seedCompany(alice.personalOrgId);
    await seedCompany(bob.personalOrgId);
    await sql("UPDATE sales.customers SET name = 'Alice Only Shop' WHERE org_id = $1 AND email = 'mtm@example.com'", [alice.personalOrgId]);
    [aliceToken, bobToken, carolToken, emptyToken] = await Promise.all([
      connect(alice, alice.personalOrgId),
      connect(bob, bob.personalOrgId),
      connect(carol, alice.personalOrgId),
      connect(erin, erin.personalOrgId),
    ]);
  });

  it("shows each company only its own sales, through every tool", async () => {
    const calls = [
      ["answer_business_question", { question: "best_customers", limit: 50 }],
      ["answer_business_question", { question: "inactive_customers", period: "custom", from: "2026-06-01", to: "2026-11-30" }],
      ["compare_designs", { topic: "revenue_by_customer" }],
    ] as const;
    for (const [name, args] of calls) {
      const mine = await call(name, { ...args }, aliceToken);
      const theirs = await call(name, { ...args }, bobToken);
      if (name !== "answer_business_question" || args.question === "best_customers") expect(JSON.stringify(mine)).toContain("Alice Only Shop");
      expect(JSON.stringify(theirs)).not.toContain("Alice Only Shop");
    }
  });

  it("shares a company's sales with its members (the data belongs to the company)", async () => {
    const rows = rowsOf(await call("answer_business_question", { question: "best_customers", limit: 50 }, carolToken));
    expect(rows.map((r) => r.customer)).toContain("Alice Only Shop");
  });

  it("ignores a company or user ID smuggled into tool arguments", async () => {
    const reply = await rpc(
      "tools/call",
      { name: "answer_business_question", arguments: { question: "best_customers", limit: 50, orgId: alice.personalOrgId, org_id: alice.personalOrgId, userId: alice.userId } },
      "answer_business_question",
      bobToken,
    );
    // Either refused outright or answered from Bob's own company: never Alice's.
    expect(JSON.stringify(reply)).not.toContain("Alice Only Shop");
  });

  it("gives a company with no sales empty answers, not someone else's", async () => {
    const result = await call("answer_business_question", { question: "best_customers", limit: 50 }, emptyToken);
    expect(result.isError).toBeFalsy();
    expect(rowsOf(result)).toEqual([]);
    expect(text(result)).toContain("no sales data yet");
    const schema = await call("describe_schema", {}, emptyToken);
    for (const t of (schema.structuredContent as { tables: { rowsInYourCompany: number }[] }).tables) expect(t.rowsInYourCompany).toBe(0);
    const compare = await call("compare_designs", { topic: "customer_cities" }, emptyToken);
    expect((compare.structuredContent as { flat: unknown[] }).flat).toEqual([]);
  });
});

describe.skipIf(!hasDatabase)("learn-mcp-step-10 database rules", () => {
  const A = `rules-a-${crypto.randomUUID().slice(0, 8)}`;
  const B = `rules-b-${crypto.randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    await seedCompany(A);
    await seedCompany(B);
  });

  it("refuses a quantity of zero or less (CHECK)", async () => {
    expect(await sqlError("UPDATE sales.order_items SET quantity = -3 WHERE org_id = $1 AND order_id = 1001 AND line_no = 1", [A])).toBe("23514");
  });

  it("refuses an order line that points at another company's product (foreign key with org_id)", async () => {
    const [p] = await sql<{ product_id: number }>(
      "INSERT INTO sales.products (org_id, name, category_id, list_price) VALUES ($1, 'Only in B', 1, 100) RETURNING product_id",
      [B],
    );
    expect(await sqlError("INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, 1001, 99, $2, 1, 100)", [A, p?.product_id])).toBe("23503");
  });

  it("refuses to delete a customer who has orders, so no order loses its customer", async () => {
    expect(await sqlError("DELETE FROM sales.customers WHERE org_id = $1 AND email = 'mtm@example.com'", [A])).toBe("23503");
  });

  it("allows an email once per company, and the same email in another company", async () => {
    expect(await sqlError("INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'Copy', 'mtm@example.com', 'Lahore')", [A])).toBe("23505");
    // Both companies already hold mtm@example.com (each has its own copy of the demo data).
    const rows = await sql("SELECT org_id FROM sales.customers WHERE email = 'mtm@example.com' AND org_id IN ($1, $2)", [A, B]);
    expect(rows).toHaveLength(2);
  });

  it("refuses an empty company id and a badly formed email", async () => {
    expect(await sqlError("INSERT INTO sales.categories (org_id, name) VALUES ('', 'X')")).toBe("23514");
    expect(await sqlError("INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'X', 'not-an-email', 'Lahore')", [A])).toBe("23514");
  });

  it("runs the tools' queries in a read-only transaction, so a write is refused by Postgres", async () => {
    const code = await forTenant(inShared(A), (query) => query("DELETE FROM sales.order_items WHERE org_id = $1", [A])).then(
      () => null,
      (err: { code?: string }) => err.code,
    );
    expect(code).toBe("25006");
    const [left] = await sql<{ n: number }>("SELECT count(*)::int AS n FROM sales.order_items WHERE org_id = $1", [A]);
    expect(left?.n).toBeGreaterThan(0);
  });

  it("won't copy the demo data twice into one company", async () => {
    expect(await seedCompany(A)).toBe(0);
  });
});
