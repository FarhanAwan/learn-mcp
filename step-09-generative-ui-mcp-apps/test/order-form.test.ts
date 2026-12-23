import { beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { forTenant } from "../src/db";
import { orderFormLists } from "../src/order-form";
import { OrderFormData, OrdersPage, SalesSummary, SavedOrder } from "../src/outputs";
import { hasDatabase, seedCompany, sql } from "./db";
import { call, text } from "./mcp";
import { connect, type Person, signUp } from "./oauth";

// The data behind the three screens, from the real database. The screens check each
// answer with the schemas in src/outputs.ts, so these tests parse with them too: an
// answer that fails here would show an error box in the chat.

describe.skipIf(!hasDatabase)("learn-mcp-step-09 the data for the screens", () => {
  let alice: Person;
  let bob: Person;
  let token: string;
  const orders = async () => (await sql<{ n: number }>("SELECT count(*)::int AS n FROM sales.orders WHERE org_id = $1", [alice.personalOrgId]))[0]?.n;
  const form = async (args: Record<string, unknown> = {}): Promise<z.infer<typeof OrderFormData>> => OrderFormData.parse((await call("open_order_form", args, token)).structuredContent);

  beforeAll(async () => {
    [alice, bob] = await Promise.all([signUp("Alice"), signUp("Bob")]);
    await Promise.all([seedCompany(alice.personalOrgId), seedCompany(bob.personalOrgId)]);
    // Two of Alice's customers share a name, and one customer, in a city of its own, is only Bob's.
    await sql("INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'Twin Store', 'twin.one@example.com', 'Lahore'), ($1, 'twin store', 'twin.two@example.com', 'Multan')", [alice.personalOrgId]);
    await sql("INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'Bob Only Shop', 'bob.only@example.com', 'Bob City')", [bob.personalOrgId]);
    token = await connect(alice, alice.personalOrgId);
  });

  it("every screen gets data its own check accepts, together with an answer in words", async () => {
    for (const [tool, args, schema] of [
      ["list_orders", { limit: 5 }, OrdersPage],
      ["get_sales_summary", { groupBy: "month" }, SalesSummary],
      ["get_sales_summary", { groupBy: "customer", limit: 3 }, SalesSummary],
      ["open_order_form", {}, OrderFormData],
    ] as const) {
      const result = await call(tool, args, token);
      expect(schema.safeParse(result.structuredContent).error, tool).toBeUndefined();
      expect(text(result).length, tool).toBeGreaterThan(40);
    }
  });

  it("repeats the filters, so the table's Next button gets the right page", async () => {
    const first = OrdersPage.parse((await call("list_orders", { customer: "basket", limit: 5 }, token)).structuredContent);
    expect(first.filters).toEqual({ customer: "basket", limit: 5 });
    const second = await call("list_orders", { ...first.filters, cursor: first.nextCursor }, token);
    expect(second.isError, text(second)).toBeFalsy();
    const ids = new Set(first.orders.map((o) => o.orderId));
    expect(OrdersPage.parse(second.structuredContent).orders.some((o) => ids.has(o.orderId))).toBe(false);
  });

  it("repeats the period, so the chart's buttons ask about the same time", async () => {
    const first = SalesSummary.parse((await call("get_sales_summary", { groupBy: "month", period: "custom", from: "2026-01-01", to: "2026-06-30" }, token)).structuredContent);
    const again = SalesSummary.parse((await call("get_sales_summary", { groupBy: "product", ...first.request }, token)).structuredContent);
    expect(again.period).toEqual(first.period);
    expect(again.totals).toEqual(first.totals);
  });

  it("lists this company's customers and products, shows an email only where a name isn't enough, and saves nothing", async () => {
    const before = await orders();
    const data = await form();
    expect(data.customers.filter((c) => c.name.toLowerCase() === "twin store").map((c) => c.value)).toEqual(["twin.one@example.com", "twin.two@example.com"]);
    expect(data.customers.filter((c) => c.value.includes("@"))).toHaveLength(2);
    expect(data.customers.map((c) => c.name)).not.toContain("Bob Only Shop");
    expect(data.products.length).toBeGreaterThan(5);
    expect(data.notListed).toEqual({ customers: 0, products: 0 });
    expect(data.prefill).toEqual({ customer: null, items: [] });
    expect(await orders()).toBe(before);
  });

  it("fills in what it can match, and names what it can't, another company's customer included", async () => {
    const data = await form({ customer: "fresh basket", items: [{ product: "saffron 1g", quantity: 3 }, { product: "Moon Dust" }] });
    expect(data.prefill).toEqual({ customer: "Fresh Basket", items: [{ product: "Saffron 1g", quantity: 3 }] });
    expect(data.notFound).toEqual(["Moon Dust"]);
    expect((await form({ customer: "Twin Store" })).prefill.customer).toBeNull();
    expect((await form({ customer: "TWIN.TWO@example.com" })).prefill.customer).toBe("twin.two@example.com");
    for (const customer of ["Bob Only Shop", "bob.only@example.com"]) {
      const theirs = await form({ customer });
      expect(theirs.prefill.customer).toBeNull();
      expect(theirs.notFound).toEqual([customer]);
      expect(JSON.stringify(theirs)).not.toContain("Bob City");
    }
  });

  it("cuts a long list, says how many are missing, and keeps the chosen ones in it", async () => {
    const lists = await forTenant({ orgId: alice.personalOrgId, database: "HYPERDRIVE" }, (query) =>
      orderFormLists(query, alice.personalOrgId, { customer: "twin.two@example.com", items: [{ product: "Saffron 1g", quantity: 1 }] }, 2),
    );
    expect(lists.customers).toHaveLength(3);
    expect(lists.customers.at(-1)?.value).toBe("twin.two@example.com");
    expect(lists.products.map((p) => p.name)).toContain("Saffron 1g");
    const all = await form();
    expect(lists.notListed).toEqual({ customers: all.customers.length - 3, products: all.products.length - lists.products.length });
  });

  it("saves what the form sends: the customer value it was given, the lines and the date", async () => {
    const data = await form();
    for (const customer of ["Fresh Basket", "twin.one@example.com"]) {
      const before = await orders();
      const result = await call("create_order", { customer, items: [{ product: "Saffron 1g", quantity: 3 }], orderDate: data.today }, token);
      expect(result.isError, text(result)).toBeFalsy();
      const saved = SavedOrder.parse(result.structuredContent);
      expect(saved.total).toBe(3 * (data.products.find((p) => p.name === "Saffron 1g")?.price ?? 0));
      expect(await orders()).toBe((before ?? 0) + 1);
    }
  });
});
