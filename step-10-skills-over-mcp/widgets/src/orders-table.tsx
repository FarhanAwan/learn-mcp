// The orders table: one page of orders, their lines on request, and buttons for the
// next and the previous page.

import type { App } from "@modelcontextprotocol/ext-apps";
import { Fragment, useState } from "react";
import type { z } from "zod";
import { OrdersPage } from "../../src/outputs";
import { day, money, number, plural } from "./format";
import { callTool, useToolResult } from "./host";
import { Notice, WhenReady } from "./screen";

type Page = z.infer<typeof OrdersPage>;

export function OrdersTable({ app }: { app: App }) {
  const received = useToolResult(app, OrdersPage);
  return (
    <WhenReady received={received} waiting="Getting the orders…">
      {(first) => <Pages key={JSON.stringify(first.filters) + (first.orders[0]?.orderId ?? "")} app={app} first={first} />}
    </WhenReady>
  );
}

function Pages({ app, first }: { app: App; first: Page }) {
  // Pages already seen stay here, so going back needs no call.
  const [pages, setPages] = useState([first]);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const page = pages[at] ?? first;
  const before = pages.slice(0, at).reduce((sum, p) => sum + p.orders.length, 0);

  async function next() {
    setProblem(null);
    if (!pages[at + 1]) {
      if (!page.nextCursor) return;
      setBusy(true);
      const answer = await callTool(app, OrdersPage, "list_orders", { ...page.filters, cursor: page.nextCursor });
      setBusy(false);
      if (!answer.ok) return setProblem(answer.message);
      setPages((seen) => [...seen.slice(0, at + 1), answer.data]);
    }
    setAt(at + 1);
    setOpen(null);
  }
  function previous() {
    setProblem(null);
    setAt(at - 1);
    setOpen(null);
  }

  return (
    <div className="stack">
      <header>
        <h1>Orders</h1>
        <p className="muted">
          {plural(page.matchingOrders, "order")}, {money(page.currency, page.matchingValue)} in total{describe(page.filters)}
        </p>
      </header>
      {page.orders.length === 0 ? (
        <Notice>No orders match. Try fewer filters, or check the spelling of the customer or product.</Notice>
      ) : (
        <div className={busy ? "scroll busy" : "scroll"} aria-busy={busy}>
          <table>
            <caption className="hidden">Orders, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col" className="wide-only">
                  Date
                </th>
                <th scope="col">Customer</th>
                <th scope="col">Lines</th>
                <th scope="col" className="num">
                  Total ({page.currency})
                </th>
              </tr>
            </thead>
            <tbody>
              {page.orders.map((order) => (
                <Fragment key={order.orderId}>
                  <tr>
                    <td>
                      #{order.orderId}
                      <span className="muted small-only">{day(order.date)}</span>
                    </td>
                    <td className="wide-only" style={{ whiteSpace: "nowrap" }}>{day(order.date)}</td>
                    <td>
                      {order.customer} <span className="muted">{order.city}</span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link"
                        aria-expanded={open === order.orderId}
                        aria-label={`${plural(order.items.length, "line")} of order ${order.orderId}`}
                        onClick={() => setOpen(open === order.orderId ? null : order.orderId)}
                      >
                        {plural(order.items.length, "line")}
                      </button>
                    </td>
                    <td className="num">
                      {order.large && <span className="tag">Large</span>} {number(order.total)}
                    </td>
                  </tr>
                  {open === order.orderId && (
                    <tr>
                      <td colSpan={5}>
                        <ul className="lines">
                          {order.items.map((item) => (
                            <li key={item.product}>
                              {number(item.quantity)} x {item.product} at {money(page.currency, item.unitPrice)}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {problem && <Notice kind="error">{problem}</Notice>}
      {(at > 0 || page.nextCursor) && (
        <nav className="row spread" aria-label="Pages">
          <span className="muted" role="status">
            {busy ? "Getting the next page…" : `${number(before + 1)} to ${number(before + page.orders.length)} of ${number(page.matchingOrders)}`}
          </span>
          <span className="row">
            <button type="button" onClick={previous} disabled={busy || at === 0}>
              Previous
            </button>
            <button type="button" onClick={next} disabled={busy || !page.nextCursor}>
              Next
            </button>
          </span>
        </nav>
      )}
    </div>
  );
}

function describe({ from, to, customer, product }: Page["filters"]) {
  const parts = [from && `from ${day(from)}`, to && `up to ${day(to)}`, customer && `customer "${customer}"`, product && `product "${product}"`].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
}
