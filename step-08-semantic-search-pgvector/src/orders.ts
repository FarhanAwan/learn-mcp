// The SQL behind list_orders, get_order, get_sales_summary and create_order.
//
// The same two guards as everywhere else: $1 is ALWAYS the caller's company and
// every table filters on it, and the transaction these run in (forTenant) has the
// company set, so row-level security filters again.

import { createHash } from "node:crypto";
import type { Query } from "./db";
import { businessToday, type DateRange, LINES, QUESTIONS, type QuestionName, type ResultRow } from "./sales";

/** Something in the request is wrong, with a message the model can act on. Nothing is saved. */
export class InvalidRequest extends Error {}

// ---------------------------------------------------------------------------
// list_orders
// ---------------------------------------------------------------------------

export type OrderFilters = { from?: string; to?: string; customer?: string; product?: string };

export type ListedOrder = {
  orderId: number;
  date: string;
  customer: string;
  city: string;
  items: { product: string; quantity: number; unitPrice: number }[];
  total: number;
};

// A cursor is a bookmark: "continue after this date and order number". It also
// carries a fingerprint of the filters, so a bookmark from one search can't
// silently skip rows in another. It holds no company: that comes from the token
// on every page, so a borrowed cursor still only pages through your own orders.
type Position = { date: string; orderId: number };

const fingerprint = (f: OrderFilters) =>
  createHash("sha256")
    .update(JSON.stringify([f.from ?? null, f.to ?? null, f.customer?.toLowerCase() ?? null, f.product?.toLowerCase() ?? null]))
    .digest("hex")
    .slice(0, 12);

export function encodeCursor(position: Position, filters: OrderFilters): string {
  return Buffer.from(JSON.stringify([position.date, position.orderId, fingerprint(filters)])).toString("base64url");
}

export function decodeCursor(cursor: string, filters: OrderFilters): Position {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    parts = null;
  }
  const [date, orderId, print] = Array.isArray(parts) ? (parts as unknown[]) : [];
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || !Number.isInteger(orderId) || Math.abs(orderId as number) > 2_147_483_647) {
    throw new InvalidRequest("That cursor isn't valid. Pass nextCursor exactly as the last page returned it, or leave cursor out to start from the first page.");
  }
  if (print !== fingerprint(filters)) {
    throw new InvalidRequest("That cursor belongs to a search with other filters. Repeat the same filters with it, or leave cursor out to start the new search from its first page.");
  }
  return { date, orderId: orderId as number };
}

// $1 company, $2 from, $3 to (both included), $4 customer, $5 product.
// position() looks for plain text, so a % or _ in a name has no special meaning.
const MATCHING = `
  matching AS (
    SELECT o.order_id, o.order_date, cu.name AS customer, cu.city
    FROM sales.orders AS o
    JOIN sales.customers AS cu ON cu.org_id = $1 AND cu.customer_id = o.customer_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
      AND ($4::text IS NULL OR position(lower($4::text) IN lower(cu.name)) > 0 OR cu.email = lower($4::text))
      AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM sales.order_items AS i
        JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = i.product_id
        WHERE i.org_id = $1 AND i.order_id = o.order_id AND position(lower($5::text) IN lower(p.name)) > 0))
  )`;

export async function listOrders(query: Query, orgId: string, filters: OrderFilters, limit: number, cursor?: string) {
  const after = cursor === undefined ? null : decodeCursor(cursor, filters);
  const params = [orgId, filters.from ?? null, filters.to ?? null, filters.customer ?? null, filters.product ?? null];

  // One row more than asked for tells us whether there is a next page.
  const rows = await query<ListedOrder>(
    `WITH ${MATCHING}, page AS (
       SELECT * FROM matching
       WHERE $6::date IS NULL OR (order_date, order_id) < ($6::date, $7::int)
       ORDER BY order_date DESC, order_id DESC LIMIT $8
     )
     SELECT g.order_id AS "orderId", to_char(g.order_date, 'YYYY-MM-DD') AS date, g.customer, g.city,
            coalesce(json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unitPrice', i.unit_price::float8) ORDER BY i.line_no)
                     FILTER (WHERE i.order_id IS NOT NULL), '[]') AS items,
            coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
     FROM page AS g
     LEFT JOIN sales.order_items AS i ON i.org_id = $1 AND i.order_id = g.order_id
     LEFT JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = i.product_id
     GROUP BY g.order_id, g.order_date, g.customer, g.city
     ORDER BY g.order_date DESC, g.order_id DESC`,
    [...params, after?.date ?? null, after?.orderId ?? null, limit + 1],
  );
  const [all] = await query<{ orders: number; value: number }>(
    `WITH ${MATCHING}
     SELECT count(DISTINCT m.order_id)::int AS orders, coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS value
     FROM matching AS m
     LEFT JOIN sales.order_items AS i ON i.org_id = $1 AND i.order_id = m.order_id`,
    params,
  );

  const orders = rows.slice(0, limit);
  const last = orders.at(-1);
  const nextCursor = rows.length > limit && last ? encodeCursor(last, filters) : null;
  return { orders, matchingOrders: all?.orders ?? 0, matchingValue: all?.value ?? 0, nextCursor };
}

// ---------------------------------------------------------------------------
// get_order
// ---------------------------------------------------------------------------

/** One order by its number. The same answer for a number nobody has and for another company's order: the reply must not say which. */
export async function getOrder(query: Query, orgId: string, orderId: number): Promise<ListedOrder> {
  const [order] = await query<ListedOrder>(
    `SELECT o.order_id AS "orderId", to_char(o.order_date, 'YYYY-MM-DD') AS date, cu.name AS customer, cu.city,
            coalesce(json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unitPrice', i.unit_price::float8) ORDER BY i.line_no)
                     FILTER (WHERE i.order_id IS NOT NULL), '[]') AS items,
            coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
     FROM sales.orders AS o
     JOIN sales.customers AS cu ON cu.org_id = $1 AND cu.customer_id = o.customer_id
     LEFT JOIN sales.order_items AS i ON i.org_id = $1 AND i.order_id = o.order_id
     LEFT JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = i.product_id
     WHERE o.org_id = $1 AND o.order_id = $2
     GROUP BY o.order_id, o.order_date, cu.name, cu.city`,
    [orgId, orderId],
  );
  if (!order) throw new InvalidRequest(`There is no order #${orderId} in your company. Check the number with the user, or look for the order with list_orders.`);
  return order;
}

// ---------------------------------------------------------------------------
// get_sales_summary
// ---------------------------------------------------------------------------

export const GROUPS = ["month", "product", "customer"] as const;
export type Group = (typeof GROUPS)[number];

// The same reviewed queries answer_business_question runs, so the two tools can never disagree.
const GROUP_QUERY: Record<Group, QuestionName> = { month: "monthly_revenue", product: "top_products", customer: "best_customers" };

export async function salesSummary(query: Query, orgId: string, groupBy: Group, range: DateRange, limit: number) {
  const question = QUESTIONS[GROUP_QUERY[groupBy]];
  const params = [orgId, range.from, range.to];
  const rows = await query<ResultRow>(question.sql, question.usesLimit ? [...params, limit] : params);
  const [totals] = await query<{ orders: number; units: number; revenue: number; months: number; products: number; customers: number }>(
    `WITH ${LINES}
     SELECT count(DISTINCT order_id)::int AS orders, coalesce(sum(quantity), 0)::int AS units,
            coalesce(round(sum(amount), 2), 0)::float8 AS revenue,
            count(DISTINCT date_trunc('month', order_date))::int AS months,
            count(DISTINCT product_id)::int AS products, count(DISTINCT customer_id)::int AS customers
     FROM lines`,
    params,
  );
  const t = totals ?? { orders: 0, units: 0, revenue: 0, months: 0, products: 0, customers: 0 };
  const groups = { month: t.months, product: t.products, customer: t.customers }[groupBy];
  const shown = rows.reduce((sum, r) => sum + Math.round(Number(r.revenue) * 100), 0);
  return {
    rows,
    totals: { orders: t.orders, units: t.units, revenue: t.revenue },
    // What a short list leaves out, so the model never takes a top 10 for the whole.
    notShown: { groups: groups - rows.length, revenue: (Math.round(t.revenue * 100) - shown) / 100 },
  };
}

// ---------------------------------------------------------------------------
// create_order
// ---------------------------------------------------------------------------

export type NewOrder = { customer: string; items: { product: string; quantity: number }[]; orderDate?: string };

const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(", ");

/** Save one order with its lines. Call it inside a forTenant(..., { write: true }) transaction: all of it is saved, or none. */
export async function createOrder(query: Query, orgId: string, order: NewOrder, today = businessToday()) {
  const date = order.orderDate ?? today;
  if (date > today) throw new InvalidRequest(`The order date ${date} is in the future (today is ${today}). Use today's date or an earlier one.`);
  const oldest = new Date(`${today}T00:00:00Z`);
  oldest.setUTCFullYear(oldest.getUTCFullYear() - 1);
  if (date < oldest.toISOString().slice(0, 10)) throw new InvalidRequest(`The order date ${date} is more than a year ago. Check the year with the user.`);

  const seen = new Set<string>();
  for (const { product } of order.items) {
    if (seen.has(product.toLowerCase())) throw new InvalidRequest(`"${product}" is on the order twice. Put each product on one line with the total quantity.`);
    seen.add(product.toLowerCase());
  }

  // "Not found" is the same answer whether the name exists nowhere or only in
  // another company: the query can't see the other company, so neither can the reply.
  const customers = await query<{ id: number; name: string; email: string }>(
    `SELECT customer_id AS id, name, email FROM sales.customers
     WHERE org_id = $1 AND (lower(name) = lower($2) OR email = lower($2)) ORDER BY email LIMIT 5`,
    [orgId, order.customer],
  );
  const customer = customers[0];
  if (!customer) {
    const near = await query<{ name: string }>(
      `SELECT name FROM sales.customers
       WHERE org_id = $1 AND position(lower(split_part($2, ' ', 1)) IN lower(name)) > 0 ORDER BY name LIMIT 5`,
      [orgId, order.customer],
    );
    const hint = near.length ? ` Did you mean ${quoted(near.map((c) => c.name))}? Ask the user.` : " Check the name with the user. This tool can't add a new customer.";
    throw new InvalidRequest(`No customer "${order.customer}" in your company.${hint}`);
  }
  if (customers.length > 1) {
    throw new InvalidRequest(`${customers.length} customers are called "${order.customer}". Use the email of the right one: ${customers.map((c) => c.email).join(", ")}.`);
  }

  const names = order.items.map((i) => i.product.toLowerCase());
  const products = await query<{ id: number; name: string }>(
    `SELECT product_id AS id, name FROM sales.products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
    [orgId, names],
  );
  const missing = order.items.filter((i) => !products.some((p) => p.name.toLowerCase() === i.product.toLowerCase())).map((i) => i.product);
  if (missing.length) {
    const catalog = await query<{ name: string }>(`SELECT name FROM sales.products WHERE org_id = $1 ORDER BY name LIMIT 30`, [orgId]);
    const hint = catalog.length ? ` Products in your catalog: ${quoted(catalog.map((p) => p.name))}.` : " Your catalog is empty.";
    throw new InvalidRequest(`Not in your product catalog: ${quoted(missing)}. Nothing was saved.${hint}`);
  }
  // Names are unique in exact spelling only, so "Rice" and "rice" could both exist.
  const lines = order.items.map((item, i) => {
    const same = products.filter((p) => p.name.toLowerCase() === item.product.toLowerCase());
    const product = same.find((p) => p.name === item.product) ?? (same.length === 1 ? same[0] : undefined);
    if (!product) throw new InvalidRequest(`More than one product is called "${item.product}". Use the exact spelling: ${quoted(same.map((p) => p.name))}.`);
    return { lineNo: i + 1, productId: product.id, quantity: item.quantity };
  });

  const [header] = await query<{ id: number }>(
    `INSERT INTO sales.orders (org_id, customer_id, order_date) VALUES ($1, $2, $3::date) RETURNING order_id AS id`,
    [orgId, customer.id, date],
  );
  if (!header) throw new Error("The order was not inserted.");
  // The price is copied from the catalog by the database, in the same statement
  // that writes the line. No price ever comes from the model.
  const saved = await query<{ lineNo: number; productId: number; quantity: number; unitPrice: number; amount: number }>(
    `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
     SELECT $1, $2, l.line_no, p.product_id, l.quantity, p.list_price
     FROM unnest($3::int[], $4::int[], $5::int[]) AS l(line_no, product_id, quantity)
     JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = l.product_id
     RETURNING line_no AS "lineNo", product_id AS "productId", quantity, unit_price::float8 AS "unitPrice", (quantity * unit_price)::float8 AS amount`,
    [orgId, header.id, lines.map((l) => l.lineNo), lines.map((l) => l.productId), lines.map((l) => l.quantity)],
  );
  // Throwing here undoes the header too: the whole order is saved, or none of it.
  if (saved.length !== lines.length) throw new Error("Not every order line was inserted.");

  const items = saved
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((s) => ({ product: products.find((p) => p.id === s.productId)?.name ?? "", quantity: s.quantity, unitPrice: s.unitPrice, amount: s.amount }));
  return { orderId: header.id, date, customer: customer.name, items, total: Math.round(items.reduce((sum, i) => sum + i.amount, 0) * 100) / 100 };
}
