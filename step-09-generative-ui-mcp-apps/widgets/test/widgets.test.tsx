import { ProtocolError } from "@modelcontextprotocol/client";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OUTCOME_KEY } from "../../src/outputs";
import { OrderForm } from "../src/order-form";
import { OrdersTable } from "../src/orders-table";
import { fillMonths, SalesChart, ticksFor } from "../src/sales-chart";
import { type Call, ok, refused, type Result, show } from "./host";
import { formData, NASTY, ordersPage, savedOrder, summary } from "./samples";

const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const type = (label: string | RegExp, value: string, at = 0) => fireEvent.change(screen.getAllByLabelText(label)[at] as HTMLElement, { target: { value } });
const body = () => document.body.textContent ?? "";
const COMPANY_KEY = /org|company|tenant|user/i;

describe("every widget", () => {
  const views = [
    ["orders table", (app: never) => <OrdersTable app={app} />],
    ["sales chart", (app: never) => <SalesChart app={app} />],
    ["order form", (app: never) => <OrderForm app={app} />],
  ] as const;
  for (const [name, view] of views) {
    it(`${name}: waits, then says what went wrong, in the server's own words`, async () => {
      const { bridge } = await show(view as never, null);
      expect(screen.getByRole("status").textContent).toContain("…");
      await act(async () => bridge.sendToolResult(refused("The company's database didn't answer just now.") as never));
      expect((await screen.findByRole("alert")).textContent).toContain("database didn't answer");
    });
    it(`${name}: says so when the data is missing, cut short, or the call is cancelled`, async () => {
      const { bridge } = await show(view as never, { content: [{ type: "text", text: "only text" }] });
      expect((await screen.findByRole("alert")).textContent).toContain("didn't arrive complete");
      await act(async () => bridge.sendToolResult(ok({ currency: "PKR", orders: "cut" }) as never));
      expect(screen.getByRole("alert").textContent).toContain("didn't arrive complete");
      await act(async () => bridge.sendToolCancelled({ reason: "user" }));
      expect(screen.getByRole("alert").textContent).toContain("cancelled");
    });
  }

  it("follows the host's theme and colours, also when they change", async () => {
    const { bridge } = await show((app) => <OrdersTable app={app} />, ok(ordersPage()), { context: { theme: "dark", styles: { variables: { "--color-text-primary": "#abcdef" } as never } } });
    const root = document.documentElement;
    await waitFor(() => expect(root.style.colorScheme).toBe("dark"));
    expect(root.style.getPropertyValue("--color-text-primary")).toBe("#abcdef");
    await act(async () => bridge.sendHostContextChange({ theme: "light" }));
    await waitFor(() => expect(root.style.colorScheme).toBe("light"));
  });
});

describe("OrdersTable", () => {
  it("shows the orders, the total of all pages, and large as a word", async () => {
    await show((app) => <OrdersTable app={app} />, ok(ordersPage()));
    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(rows).toHaveLength(6);
    expect(rows[1]?.textContent).toContain("#1257");
    expect(rows[1]?.textContent).toContain("28 Nov 2026");
    expect(body()).toContain("12 orders, PKR ");
    expect(screen.getAllByText("Large").length).toBeGreaterThan(0);
    await click("1 line of order 1257");
    expect(body()).toContain("1 x Basmati Rice 5kg at PKR 450");
  });

  it("gets the next page through the host with the same filters, and goes back without a call", async () => {
    const { calls } = await show((app) => <OrdersTable app={app} />, ok(ordersPage()), { onCall: (c) => ok(ordersPage(Number(String(c.arguments?.cursor).slice(-1)))) });
    await click("Next");
    await screen.findByText("#1252");
    expect(calls).toEqual([{ name: "list_orders", arguments: { from: "2026-11-01", to: "2026-11-30", limit: 5, cursor: "cursor-1" } }]);
    expect(body()).toContain("6 to 10 of 12");
    await click("Previous");
    await click("Next");
    expect(calls).toHaveLength(1);
    await click("Next");
    await screen.findByText("11 to 12 of 12");
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the page it has when the next one fails", async () => {
    await show((app) => <OrdersTable app={app} />, ok(ordersPage()), { onCall: () => refused("You have no access to this company any more.") });
    await click("Next");
    expect((await screen.findByRole("alert")).textContent).toContain("no access");
    expect(screen.getByText("#1257")).toBeTruthy();
  });

  it("says when nothing matches", async () => {
    await show((app) => <OrdersTable app={app} />, ok({ ...ordersPage(0, 5, 0) }));
    expect(body()).toContain("No orders match");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows page code in a customer's name as plain text", async () => {
    const page = ordersPage();
    (page.orders[0] as { customer: string }).customer = NASTY;
    await show((app) => <OrdersTable app={app} />, ok(page));
    expect(body()).toContain(NASTY);
    expect(document.querySelector("img, table script")).toBeNull();
    expect((window as { hacked?: number }).hacked).toBeUndefined();
  });
});

describe("SalesChart", () => {
  it("keeps a month without sales on the time axis", () => {
    expect(fillMonths(summary("month").rows).map((m) => [m.month, m.revenue])).toEqual([
      ["2026-01", 412_300],
      ["2026-02", 0],
      ["2026-03", 731_850.5],
      ["2026-04", 598_000],
      ["2026-05", 905_400],
    ]);
    expect(fillMonths([{ month: "2025-11", revenue: 1 }, { month: "2026-02", revenue: 1 }]).map((m) => m.month)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(fillMonths([])).toEqual([]);
  });

  it("draws an axis of round steps that covers the largest value", () => {
    expect(ticksFor(905_400)).toEqual([0, 250_000, 500_000, 750_000, 1_000_000]);
    expect(ticksFor(1_000)).toEqual([0, 250, 500, 750, 1000]);
    for (const max of [0.5, 3, 7, 99, 12_345, 8_000_001]) {
      const ticks = ticksFor(max);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(max);
      expect(ticks.length).toBeLessThanOrEqual(6);
    }
    expect(ticksFor(0)).toEqual([0]);
  });

  it("draws one column per month, reads them out from the keyboard, and has a table of the numbers", async () => {
    await show((app) => <SalesChart app={app} />, ok(summary("month")));
    const heights = [...document.querySelectorAll<HTMLElement>(".column")].map((c) => Number.parseFloat(c.style.height));
    expect(heights).toHaveLength(5);
    expect(heights[1]).toBe(0);
    expect(heights[4]).toBeCloseTo(90.54);
    expect(screen.getByRole("status").textContent).toContain("best month, May 2026");
    fireEvent.keyDown(screen.getByLabelText(/Columns of revenue/), { key: "ArrowLeft" });
    expect(screen.getByRole("status").textContent).toContain("PKR 598,000");
    expect(screen.getByText("Show the numbers")).toBeTruthy();
  });

  it("asks again through the host when the grouping changes, for the same period", async () => {
    const { calls } = await show((app) => <SalesChart app={app} />, ok(summary("month")), { onCall: (c) => ok(summary(c.arguments?.groupBy as "product")) });
    await click("By product");
    await screen.findByText(/Revenue by product/);
    expect(calls).toEqual([{ name: "get_sales_summary", arguments: { groupBy: "product", period: "this_year", limit: 10 } }]);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(body()).toContain("Not shown: 3 more products worth PKR 91,200");
  });

  it("says when there are no sales, and shows page code as text", async () => {
    const { bridge } = await show((app) => <SalesChart app={app} />, ok({ ...summary("month"), rows: [], totals: { orders: 0, units: 0, revenue: 0 } }));
    expect(body()).toContain("No sales in this period");
    const products = summary("product");
    (products.rows[0] as { product: string }).product = NASTY;
    await act(async () => bridge.sendToolResult(ok(products) as never));
    expect(body()).toContain(NASTY);
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("OrderForm", () => {
  const prefilled = formData({ prefill: { customer: "Fresh Basket", items: [{ product: "Saffron 1g", quantity: 3 }] } });
  const form = (data: ReturnType<typeof formData>, onCall?: (c: Call) => Promise<Result> | Result, more = {}) => show((app) => <OrderForm app={app} />, ok(data), { onCall, ...more });

  it("starts with what the user already said, and saves nothing until the second button", async () => {
    const { calls, told } = await form(prefilled, () => ok(savedOrder()));
    expect((screen.getByLabelText("Customer") as HTMLSelectElement).value).toBe("Fresh Basket");
    expect(body()).toContain("PKR 2,700");
    await click("Check the order");
    expect(body()).toContain("can't be undone");
    expect(calls).toEqual([]);
    await click("Save this order");
    await screen.findByText("Order #1258 is saved");
    expect(calls).toEqual([{ name: "create_order", arguments: { customer: "Fresh Basket", items: [{ product: "Saffron 1g", quantity: 3 }], orderDate: "2026-12-22" } }]);
    // No company, user or price: the server knows the first two and looks up the third.
    expect(Object.keys(calls[0]?.arguments ?? {}).filter((k) => COMPANY_KEY.test(k) || /price/i.test(k))).toEqual([]);
    await waitFor(() => expect(told.join()).toContain("order #1258"));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("fills in from empty: adds and removes lines, and says what is missing", async () => {
    const { calls } = await form(formData(), () => ok(savedOrder()));
    await click("Check the order");
    expect(body()).toContain("Choose a customer.");
    expect(body()).toContain("Choose a product.");
    type("Customer", "Daily Mart");
    type("Product", "Lentils 1kg");
    type("Quantity", "0");
    await click("Add a product");
    type("Product", "Lentils 1kg", 1);
    await click("Check the order");
    expect(body()).toContain("1 to 10,000.");
    expect(body()).toContain("already on the order");
    await click("Remove line 2");
    type("Quantity", "12");
    await click("Check the order");
    await click("Save this order");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.arguments).toMatchObject({ customer: "Daily Mart", items: [{ product: "Lentils 1kg", quantity: 12 }] });
  });

  it("sends one order however often Save is pressed", async () => {
    let finish: (r: Result) => void = () => undefined;
    const { calls } = await form(prefilled, () => new Promise<Result>((resolve) => (finish = resolve)));
    await click("Check the order");
    await click("Save this order");
    await click("Saving…");
    await click("Saving…");
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => finish(ok(savedOrder())));
    await screen.findByText("Order #1258 is saved");
    expect(calls).toHaveLength(1);
  });

  it("goes back to the form with the server's reason when the order is refused", async () => {
    await form(prefilled, () => refused('No customer "Fresh Basket" in your company.'));
    await click("Check the order");
    await click("Save this order");
    expect((await screen.findByRole("alert")).textContent).toContain('No customer "Fresh Basket"');
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("3");
  });

  it("stops, and doesn't offer Save again, when nobody knows whether it was saved", async () => {
    for (const answer of [
      () => refused("The connection dropped while saving.", { [OUTCOME_KEY]: "unknown" }),
      () => {
        throw new Error("the host lost the server");
      },
      // A success whose data was lost on the way was still a success.
      () => ({ content: [{ type: "text" as const, text: "Saved order #1258" }] }),
    ]) {
      const { page } = await form(prefilled, answer);
      await click("Check the order");
      await click("Save this order");
      await screen.findByText("Was the order saved?");
      expect(screen.queryByRole("button", { name: /save this/i })).toBeNull();
      page.unmount();
    }
  });

  it("says to use the chat when the app can't call tools for a screen", async () => {
    await form(prefilled, () => {
      throw new ProtocolError(-32601, "Method not found");
    });
    await click("Check the order");
    await click("Save this order");
    expect((await screen.findByRole("alert")).textContent).toContain("Ask for it in the chat");
  });

  it("shows the saved order, not an empty form, when the host kept it", async () => {
    const kept: unknown[] = [];
    const capabilities = { serverTools: {}, viewState: { maxBytes: 10_000 } };
    const first = await form(prefilled, () => ok(savedOrder()), { capabilities, context: { viewState: null }, onViewState: (s: unknown) => kept.push(s) });
    await click("Check the order");
    await click("Save this order");
    await waitFor(() => expect(kept).toHaveLength(1), { timeout: 3000 });
    first.page.unmount();
    await form(prefilled, undefined, { capabilities, context: { viewState: kept[0] } });
    expect(await screen.findByText("Order #1258 is saved")).toBeTruthy();
  });

  it("names what it couldn't match, and lets a long list be typed", async () => {
    await form(formData({ notFound: ["Fresh Baskets"], notListed: { customers: 250, products: 0 } }));
    expect(body()).toContain('Not in your lists, so please choose: "Fresh Baskets"');
    expect(screen.getByLabelText(/Customer \(type the full name\)/).tagName).toBe("INPUT");
    // A locked frame drops the submit event of a <form>, so there must be none.
    expect(document.querySelector("form")).toBeNull();
  });
});
