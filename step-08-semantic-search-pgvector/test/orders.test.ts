import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { createOrder, decodeCursor, encodeCursor } from "../src/orders";
import { businessToday } from "../src/sales";
import { hasDatabase, inShared, seedCompany, sql } from "./db";
import { call, rpc, text, type ToolResult } from "./mcp";
import { connect, signUp, type Person } from "./oauth";

const DEMO_ORDERS = 255;
const DEMO_TOTAL = 4_902_040;

type Order = { orderId: number; date: string; customer: string; items: { product: string; quantity: number; unitPrice: number }[]; total: number };
type Page = { orders: Order[]; matchingOrders: number; matchingValue: number; nextCursor: string | null };
const page = (result: ToolResult) => {
  expect(result.isError, text(result)).toBeFalsy();
  return result.structuredContent as Page;
};

describe("learn-mcp-step-08 cursors and dates (no database)", () => {
  it("reads back its own cursor, and refuses a broken one or one from other filters", () => {
    const cursor = encodeCursor({ date: "2026-05-01", orderId: 1042 }, { customer: "Fresh" });
    expect(decodeCursor(cursor, { customer: "fresh" })).toEqual({ date: "2026-05-01", orderId: 1042 });
    expect(() => decodeCursor(cursor, { customer: "City" })).toThrow("other filters");
    for (const bad of ["garbage", "", btoa('["2026-99-99",1,"x"]'), btoa('{"a":1}'), btoa('["2026-05-01","1; DROP TABLE","x"]')]) {
      expect(() => decodeCursor(bad, {})).toThrow("isn't valid");
    }
  });

  it("takes today's date from the companies' time zone, not from UTC", () => {
    expect(businessToday(new Date("2026-12-17T18:59:00Z"))).toBe("2026-12-17");
    expect(businessToday(new Date("2026-12-17T19:01:00Z"))).toBe("2026-12-18");
  });
});

describe.skipIf(!hasDatabase)("learn-mcp-step-08 list_orders and get_sales_summary", () => {
  let token: string;
  beforeAll(async () => {
    const alice = await signUp("Alice");
    await seedCompany(alice.personalOrgId);
    token = await connect(alice, alice.personalOrgId);
  });

  it("pages through every order once, newest first, and stops", async () => {
    const seen: Order[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = page(await call("list_orders", { limit: 50, ...(cursor ? { cursor } : {}) }, token));
      expect(p.matchingOrders).toBe(DEMO_ORDERS);
      expect(p.matchingValue).toBe(DEMO_TOTAL);
      seen.push(...p.orders);
      cursor = p.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 20);
    expect(pages).toBe(6);
    expect(seen).toHaveLength(DEMO_ORDERS);
    expect(new Set(seen.map((o) => o.orderId)).size).toBe(DEMO_ORDERS);
    const keys = seen.map((o) => `${o.date} ${String(o.orderId).padStart(8, "0")}`);
    expect(keys).toEqual([...keys].sort().reverse());
    expect(Math.round(seen.reduce((s, o) => s + o.total, 0) * 100) / 100).toBe(DEMO_TOTAL);
  });

  it("returns 20 orders unless asked, in an answer a model can hold", async () => {
    const result = await call("list_orders", {}, token);
    expect(page(result).orders).toHaveLength(20);
    expect(text(result).length).toBeLessThan(6_000);
  });

  it("filters by date, customer and product", async () => {
    const november = page(await call("list_orders", { from: "2026-11-01", to: "2026-11-30", limit: 50 }, token));
    expect(november.orders.length).toBeGreaterThan(0);
    expect(november.orders.every((o) => o.date.startsWith("2026-11-"))).toBe(true);
    const fresh = page(await call("list_orders", { customer: "fresh bas", limit: 50 }, token));
    expect(new Set(fresh.orders.map((o) => o.customer))).toEqual(new Set(["Fresh Basket"]));
    const saffron = page(await call("list_orders", { product: "SAFFRON" }, token));
    expect(saffron.orders.map((o) => o.orderId)).toEqual([1212]);
    expect(saffron.orders[0]?.items.some((i) => i.product === "Saffron 1g")).toBe(true);
    // % is a letter here, not a wildcard.
    expect(page(await call("list_orders", { customer: "%%" }, token)).orders).toEqual([]);
  });

  it("gives a recoverable error for a bad cursor, a cursor from another search, and swapped dates", async () => {
    const bad = await call("list_orders", { cursor: "nonsense" }, token);
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("leave cursor out");
    const { nextCursor } = page(await call("list_orders", { limit: 5 }, token));
    const other = await call("list_orders", { cursor: nextCursor, customer: "Fresh" }, token);
    expect(text(other)).toContain("other filters");
    expect(text(await call("list_orders", { from: "2026-03-01", to: "2026-02-01" }, token))).toContain("Swap");
  });

  it("summarizes by month, product and customer with the same total", async () => {
    for (const groupBy of ["month", "product", "customer"]) {
      const s = (await call("get_sales_summary", { groupBy, limit: 50 }, token)).structuredContent as {
        rows: { revenue: number }[];
        totals: { orders: number; revenue: number };
        notShown: { groups: number; revenue: number };
      };
      expect(s.totals).toMatchObject({ orders: DEMO_ORDERS, revenue: DEMO_TOTAL });
      expect(Math.round(s.rows.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100).toBe(DEMO_TOTAL);
      expect(s.notShown).toEqual({ groups: 0, revenue: 0 });
    }
  });

  it("says what a short list leaves out", async () => {
    const result = await call("get_sales_summary", { groupBy: "customer", limit: 3 }, token);
    const s = result.structuredContent as { rows: { revenue: number }[]; notShown: { groups: number; revenue: number } };
    expect(s.rows).toHaveLength(3);
    expect(s.notShown.groups).toBeGreaterThan(0);
    expect(Math.round((s.rows.reduce((sum, r) => sum + r.revenue, 0) + s.notShown.revenue) * 100) / 100).toBe(DEMO_TOTAL);
    expect(text(result)).toContain("Not shown:");
  });
});

describe.skipIf(!hasDatabase)("learn-mcp-step-08 create_order", () => {
  let alice: Person;
  let token: string;
  const count = async () => {
    const [row] = await sql<{ orders: number; items: number }>(
      "SELECT (SELECT count(*)::int FROM sales.orders WHERE org_id = $1) AS orders, (SELECT count(*)::int FROM sales.order_items WHERE org_id = $1) AS items",
      [alice.personalOrgId],
    );
    return row;
  };

  beforeAll(async () => {
    alice = await signUp("Alice");
    await seedCompany(alice.personalOrgId);
    token = await connect(alice, alice.personalOrgId);
  });

  it("is marked as a write that adds and isn't safe to repeat", async () => {
    const tool = (await rpc("tools/list", {}, undefined, token)).result?.tools?.find((t) => t.name === "create_order");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });

  it("saves the order and its lines at today's catalog price, which then stays", async () => {
    const before = await count();
    const result = await call("create_order", { customer: "fresh basket", items: [{ product: "Basmati Rice 5kg", quantity: 2 }, { product: "saffron 1g", quantity: 1 }] }, token);
    expect(result.isError, text(result)).toBeFalsy();
    const saved = result.structuredContent as { orderId: number; date: string; customer: string; items: { product: string; unitPrice: number; amount: number }[]; total: number };
    expect(saved).toMatchObject({ customer: "Fresh Basket", date: businessToday() });
    expect(saved.items[0]).toMatchObject({ product: "Basmati Rice 5kg", unitPrice: 2650, amount: 5300 });
    expect(await count()).toEqual({ orders: (before?.orders ?? 0) + 1, items: (before?.items ?? 0) + 2 });
    // The catalog price changes; the order keeps the price of its day.
    await sql("UPDATE sales.products SET list_price = 9999 WHERE org_id = $1 AND name = 'Basmati Rice 5kg'", [alice.personalOrgId]);
    const newest = page(await call("list_orders", { limit: 1 }, token)).orders[0];
    expect(newest).toMatchObject({ orderId: saved.orderId, total: saved.total });
    expect(newest?.items[0]?.unitPrice).toBe(2650);
  });

  it("saves nothing at all when a line fails after the header was written", async () => {
    const before = await count();
    // Two lines for one product break UNIQUE (org_id, order_id, product_id). The tool refuses that
    // earlier, so break the INSERT itself: the second statement of the transaction fails.
    const failing = forTenant(
      inShared(alice.personalOrgId),
      (query) =>
        createOrder((sqlText, params) => query(sqlText.replace("l.quantity, p.list_price", "-1, p.list_price"), params), alice.personalOrgId, {
          customer: "Fresh Basket",
          items: [{ product: "Saffron 1g", quantity: 1 }],
        }),
      { write: true },
    );
    await expect(failing).rejects.toMatchObject({ code: "23514" });
    expect(await count()).toEqual(before);
  });

  it("explains what to fix, and saves nothing, when the order isn't valid", async () => {
    const before = await count();
    const item = { product: "Saffron 1g", quantity: 1 };
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const cases: [Record<string, unknown>, string][] = [
      [{ customer: "Fresh Baskets", items: [item] }, 'Did you mean "Fresh Basket"'],
      [{ customer: "Zzz Traders", items: [item] }, "can't add a new customer"],
      [{ customer: "Fresh Basket", items: [{ product: "Gold Bar", quantity: 1 }] }, "Products in your catalog"],
      [{ customer: "Fresh Basket", items: [item, { product: "SAFFRON 1G", quantity: 2 }] }, "twice"],
      [{ customer: "Fresh Basket", items: [item], orderDate: tomorrow }, "in the future"],
      [{ customer: "Fresh Basket", items: [item], orderDate: "2016-01-01" }, "more than a year ago"],
    ];
    for (const [args, message] of cases) {
      const result = await call("create_order", args, token);
      expect(result.isError, message).toBe(true);
      expect(text(result)).toContain(message);
    }
    expect(await count()).toEqual(before);
  });

  it("refuses input outside the schema: no lines, zero or part units, a price, a company", async () => {
    const before = await count();
    const item = { product: "Saffron 1g", quantity: 1 };
    for (const args of [
      { customer: "Fresh Basket", items: [] },
      { customer: "Fresh Basket", items: [{ ...item, quantity: 0 }] },
      { customer: "Fresh Basket", items: [{ ...item, quantity: 1.5 }] },
      { customer: "Fresh Basket", items: [{ ...item, quantity: 10_001 }] },
      { customer: "Fresh Basket", items: [{ ...item, unitPrice: 1 }] },
      { customer: "Fresh Basket", items: [item], orgId: "another-company" },
      { customer: "Fresh Basket", items: [item], orderDate: "2026-02-31" },
    ]) {
      const reply = await rpc("tools/call", { name: "create_order", arguments: args }, "create_order", token);
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(args)).toBe(true);
    }
    expect(await count()).toEqual(before);
  });
});
