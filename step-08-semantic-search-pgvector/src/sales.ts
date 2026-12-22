// The fixed SQL behind the tools that answer questions (src/orders.ts has the order tools). The model never writes SQL:
// it picks a question by name, and values (the company, dates, a limit) travel
// as parameters ($1, $2, ...), never pasted into the SQL text.
//
// $1 is ALWAYS the caller's company (org_id), taken from the verified token.
// Every table read below filters on it, including tables reached by a join.

import type { Query } from "./db";

type Value = string | number | null;
export type ResultRow = Record<string, Value>;

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export const PERIODS = ["all_time", "last_month", "last_3_months", "last_12_months", "this_year", "this_fiscal_year", "custom"] as const;
export type Period = (typeof PERIODS)[number];

/** A date range: from is inclusive, to is exclusive; null means no limit on that side. */
export type DateRange = { from: string | null; to: string | null; label: string };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month, 1));

/**
 * Turn a named period into dates, counted from `today` (a date at midnight UTC). Throws a message the model can act on.
 * `fiscalStart` is the month (1 to 12) the company's financial year starts, from its settings.
 */
export function resolvePeriod(period: Period, today: Date, from?: string, to?: string, fiscalStart = 1): DateRange {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  switch (period) {
    case "all_time":
      return { from: null, to: null, label: "all time" };
    case "last_month":
      return { from: iso(monthStart(y, m - 1)), to: iso(monthStart(y, m)), label: `last month (${iso(monthStart(y, m - 1)).slice(0, 7)})` };
    case "last_3_months":
      return { from: iso(monthStart(y, m - 3)), to: iso(monthStart(y, m)), label: "the last 3 full months" };
    case "last_12_months":
      return { from: iso(monthStart(y, m - 12)), to: iso(monthStart(y, m)), label: "the last 12 full months" };
    case "this_year":
      return { from: `${y}-01-01`, to: iso(new Date(Date.UTC(y, m, today.getUTCDate() + 1))), label: `${y} so far` };
    case "this_fiscal_year": {
      // Before its first month comes round, we are still in the year that started last calendar year.
      const start = monthStart(m + 1 >= fiscalStart ? y : y - 1, fiscalStart - 1);
      return { from: iso(start), to: iso(new Date(Date.UTC(y, m, today.getUTCDate() + 1))), label: `the financial year from ${iso(start)} so far` };
    }
    case "custom": {
      if (!from || !to) throw new Error('A custom period needs both "from" and "to" dates (YYYY-MM-DD).');
      if (from > to) throw new Error(`"from" (${from}) is after "to" (${to}). Swap them and try again.`);
      const end = new Date(`${to}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      return { from, to: iso(end), label: `${from} to ${to}` };
    }
  }
}

/** A real calendar date in YYYY-MM-DD form (rejects 2026-02-31). */
export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && iso(d) === value;
}

/**
 * Today's date where the companies work. At 2 a.m. in Karachi it is still
 * yesterday in UTC, and an order entered then belongs to today.
 */
export function businessToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

// ---------------------------------------------------------------------------
// answer_business_question: ten named questions
// ---------------------------------------------------------------------------

// Order lines of the caller's company in the date range. $1 org, $2 from, $3 to.
export const LINES = `
  lines AS (
    SELECT o.order_id, o.order_date, o.customer_id, i.product_id, i.quantity, i.unit_price,
           i.quantity * i.unit_price AS amount
    FROM sales.orders AS o
    JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date < $3::date)
  )`;

type Question = { title: string; description: string; sql: string; usesLimit: boolean };

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    description: "orders and revenue for each month",
    usesLimit: false,
    sql: `WITH ${LINES}
      SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
             count(DISTINCT order_id)::int AS orders,
             round(sum(amount), 2)::float8 AS revenue
      FROM lines GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    title: "Top products",
    description: "products ranked by revenue, with units sold",
    usesLimit: true,
    sql: `WITH ${LINES}
      SELECT p.name AS product, c.name AS category, sum(l.quantity)::int AS units,
             round(sum(l.amount), 2)::float8 AS revenue
      FROM lines AS l
      JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN sales.categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
      GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  best_customers: {
    title: "Best customers",
    description: "customers ranked by revenue, with their number of orders",
    usesLimit: true,
    sql: `WITH ${LINES}
      SELECT cu.name AS customer, cu.city, count(DISTINCT l.order_id)::int AS orders,
             round(sum(l.amount), 2)::float8 AS revenue
      FROM lines AS l
      JOIN sales.customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    description: "revenue and units for each product category, with its share of the total",
    usesLimit: false,
    sql: `WITH ${LINES}
      SELECT c.name AS category, sum(l.quantity)::int AS units,
             round(sum(l.amount), 2)::float8 AS revenue,
             round(100 * sum(l.amount) / sum(sum(l.amount)) OVER (), 1)::float8 AS share_percent
      FROM lines AS l
      JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN sales.categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
      GROUP BY c.name ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    title: "Revenue by city",
    description: "revenue for each city (the customer's current city), with customers and orders",
    usesLimit: false,
    sql: `WITH ${LINES}
      SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount), 2)::float8 AS revenue
      FROM lines AS l
      JOIN sales.customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.city ORDER BY revenue DESC`,
  },
  average_order_value: {
    title: "Average order value",
    description: "for each month: orders, revenue and the average value of one order",
    usesLimit: false,
    sql: `WITH ${LINES}
      SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
             count(DISTINCT order_id)::int AS orders, round(sum(amount), 2)::float8 AS revenue,
             round(sum(amount) / count(DISTINCT order_id), 2)::float8 AS average_order
      FROM lines GROUP BY 1 ORDER BY 1`,
  },
  repeat_customers: {
    title: "Repeat customers",
    description: "customers with two or more orders in the period",
    usesLimit: true,
    sql: `WITH ${LINES}
      SELECT cu.name AS customer, cu.city, count(DISTINCT l.order_id)::int AS orders,
             to_char(min(l.order_date), 'YYYY-MM-DD') AS first_order,
             to_char(max(l.order_date), 'YYYY-MM-DD') AS last_order,
             round(sum(l.amount), 2)::float8 AS revenue
      FROM lines AS l
      JOIN sales.customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
      GROUP BY cu.customer_id, cu.name, cu.city
      HAVING count(DISTINCT l.order_id) >= 2
      ORDER BY orders DESC, revenue DESC LIMIT $4`,
  },
  inactive_customers: {
    title: "Inactive customers",
    description: "customers who ordered before but placed no order in the period",
    usesLimit: true,
    sql: `SELECT cu.name AS customer, cu.city,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
             count(*)::int AS orders_ever
      FROM sales.customers AS cu
      JOIN sales.orders AS o ON o.org_id = $1 AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM sales.orders AS recent
          WHERE recent.org_id = $1 AND recent.customer_id = cu.customer_id
            AND ($2::date IS NULL OR recent.order_date >= $2::date)
            AND ($3::date IS NULL OR recent.order_date < $3::date))
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY last_order DESC LIMIT $4`,
  },
  unsold_products: {
    title: "Products not sold",
    description: "catalog products with no sale in the period, and when each last sold",
    usesLimit: true,
    sql: `SELECT p.name AS product, c.name AS category, p.list_price::float8 AS list_price,
             (SELECT to_char(max(o.order_date), 'YYYY-MM-DD')
              FROM sales.order_items AS i
              JOIN sales.orders AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
              WHERE i.org_id = $1 AND i.product_id = p.product_id) AS last_sold
      FROM sales.products AS p
      JOIN sales.categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
      WHERE p.org_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM sales.order_items AS i
          JOIN sales.orders AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
          WHERE i.org_id = $1 AND i.product_id = p.product_id
            AND ($2::date IS NULL OR o.order_date >= $2::date)
            AND ($3::date IS NULL OR o.order_date < $3::date))
      ORDER BY last_sold NULLS FIRST, product LIMIT $4`,
  },
  price_changes: {
    title: "Price changes",
    description: "products sold at more than one price in the period (each order line keeps the price of its day)",
    usesLimit: true,
    sql: `WITH ${LINES}
      SELECT p.name AS product, p.list_price::float8 AS list_price_now,
             min(l.unit_price)::float8 AS lowest_price, max(l.unit_price)::float8 AS highest_price,
             string_agg(DISTINCT l.unit_price::text, ', ') AS prices_charged,
             to_char(min(l.order_date) FILTER (WHERE l.unit_price = p.list_price), 'YYYY-MM-DD') AS list_price_first_charged
      FROM lines AS l
      JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = l.product_id
      GROUP BY p.product_id, p.name, p.list_price
      HAVING count(DISTINCT l.unit_price) > 1
      ORDER BY product LIMIT $4`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

/** The first and last order date of the company, so answers can say what the data covers. */
export async function dataRange(query: Query, orgId: string) {
  const [row] = await query<{ first: string | null; last: string | null; orders: number }>(
    `SELECT to_char(min(order_date), 'YYYY-MM-DD') AS first, to_char(max(order_date), 'YYYY-MM-DD') AS last, count(*)::int AS orders
     FROM sales.orders WHERE org_id = $1`,
    [orgId],
  );
  return { first: row?.first ?? null, last: row?.last ?? null, orders: row?.orders ?? 0 };
}

export async function answerQuestion(query: Query, orgId: string, name: QuestionName, range: DateRange, limit: number) {
  const q: Question = QUESTIONS[name];
  const params: unknown[] = [orgId, range.from, range.to];
  if (q.usesLimit) params.push(limit);
  const rows = await query<ResultRow>(q.sql, params);
  return { title: q.title, rows };
}

// ---------------------------------------------------------------------------
// compare_designs: the flat sheet vs the normalized tables
// ---------------------------------------------------------------------------

// A value in the flat sheet only counts as a number if it looks like one.
// "450.00; 1350.00" (two products in one cell) doesn't, so a naive report
// quietly skips that row: exactly what first normal form prevents.
const FLAT_NUMERIC = `unit_price ~ '^\\s*[0-9]+(\\.[0-9]+)?\\s*$' AND quantity ~ '^\\s*[0-9]+\\s*$'`;

export const TOPICS = {
  customer_cities: {
    title: "A customer's city",
    anomaly: "update anomaly",
    explanation:
      "The flat sheet copies the customer's city onto every order line. When a customer moved, someone had to change every row, and some rows were missed, so the sheet now gives one customer two cities. In the normalized design the city is stored once, in customers, so there is only one place to change it.",
  },
  revenue_by_customer: {
    title: "Revenue per customer",
    anomaly: "update anomaly and first-normal-form break",
    explanation:
      "Grouping the flat sheet by customer name and city splits a customer who has two cities into two customers. Rows that squeeze two products into one cell can't be added up, so a naive report skips them and the totals come out too low. The normalized tables give one row per customer and count every line.",
  },
  product_catalog: {
    title: "The product catalog",
    anomaly: "insert and delete anomalies",
    explanation:
      "In the flat sheet a product only exists as a copy on an order line. A new product can't be recorded until someone buys it (insert anomaly), a product sold once disappears if that one order is deleted (delete anomaly), and a cell with two products looks like a product of its own. The products table holds each product once, sold or not.",
  },
  monthly_revenue: {
    title: "Revenue by month",
    anomaly: "first-normal-form break",
    explanation:
      "A naive monthly total over the flat sheet skips every row whose price or quantity cell holds a list, so some months come out too low. The normalized order_items table has one product per row, so every line is counted.",
  },
} as const;
export type TopicName = keyof typeof TOPICS;
export const TOPIC_NAMES = Object.keys(TOPICS) as [TopicName, ...TopicName[]];

const moneyIn = (currency: string) => (n: number) => `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: Value | undefined) => (typeof v === "number" ? v : Number(v ?? 0));

export async function compareDesigns(query: Query, orgId: string, topic: TopicName, currency = "PKR") {
  const money = moneyIn(currency);
  const t = TOPICS[topic];
  let flat: ResultRow[];
  let normalized: ResultRow[];
  const differences: string[] = [];

  if (topic === "customer_cities") {
    flat = await query<ResultRow>(
      `SELECT customer_name AS customer, customer_city AS city, count(*)::int AS rows,
              min(order_date) AS first_order, max(order_date) AS last_order
       FROM staging.flat_sales
       WHERE org_id = $1 AND customer_email IN (
         SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
         GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
       GROUP BY customer_email, customer_name, customer_city ORDER BY customer, city`,
      [orgId],
    );
    normalized = await query<ResultRow>(
      `SELECT name AS customer, city FROM sales.customers
       WHERE org_id = $1 AND email IN (
         SELECT lower(trim(customer_email)) FROM staging.flat_sales WHERE org_id = $1
         GROUP BY 1 HAVING count(DISTINCT customer_city) > 1)
       ORDER BY customer`,
      [orgId],
    );
    for (const c of normalized) {
      const rows = flat.filter((f) => f.customer === c.customer);
      differences.push(
        `${c.customer}: the flat sheet shows ${rows.length} cities (${rows.map((r) => `${r.city} on ${r.rows} rows`).join(", ")}); customers stores one city, ${c.city}.`,
      );
    }
    if (!normalized.length) differences.push("No customer has more than one city in this company's flat sheet.");
  } else if (topic === "revenue_by_customer") {
    flat = await query<ResultRow>(
      `SELECT customer_name AS customer, customer_city AS city,
              round(sum(quantity::numeric * unit_price::numeric), 2)::float8 AS revenue
       FROM staging.flat_sales WHERE org_id = $1 AND ${FLAT_NUMERIC}
       GROUP BY customer_name, customer_city ORDER BY revenue DESC`,
      [orgId],
    );
    normalized = await query<ResultRow>(
      `SELECT cu.name AS customer, cu.city, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
       FROM sales.customers AS cu
       JOIN sales.orders AS o ON o.org_id = $1 AND o.customer_id = cu.customer_id
       JOIN sales.order_items AS i ON i.org_id = $1 AND i.order_id = o.order_id
       WHERE cu.org_id = $1
       GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC`,
      [orgId],
    );
    const [skipped] = await query<{ rows: number }>(
      `SELECT count(*)::int AS rows FROM staging.flat_sales WHERE org_id = $1 AND NOT (${FLAT_NUMERIC})`,
      [orgId],
    );
    const flatTotal = flat.reduce((s, r) => s + num(r.revenue), 0);
    const normTotal = normalized.reduce((s, r) => s + num(r.revenue), 0);
    differences.push(`The flat sheet gives ${flat.length} customer rows; the normalized tables give ${normalized.length} customers.`);
    for (const c of normalized) {
      const parts = flat.filter((f) => f.customer === c.customer);
      if (parts.length > 1) differences.push(`${c.customer} is split into ${parts.length} rows in the flat report (${parts.map((p) => p.city).join(" and ")}).`);
    }
    differences.push(`${skipped?.rows ?? 0} flat rows hold a list of products and were skipped by the naive sum.`);
    differences.push(`Total: flat ${money(flatTotal)} vs normalized ${money(normTotal)} (missing ${money(normTotal - flatTotal)}).`);
  } else if (topic === "product_catalog") {
    flat = await query<ResultRow>(
      `SELECT product_name AS product, count(*)::int AS rows
       FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name ORDER BY product`,
      [orgId],
    );
    normalized = await query<ResultRow>(
      `SELECT p.name AS product, c.name AS category, p.list_price::float8 AS list_price,
              count(i.order_id)::int AS times_sold
       FROM sales.products AS p
       JOIN sales.categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
       LEFT JOIN sales.order_items AS i ON i.org_id = $1 AND i.product_id = p.product_id
       WHERE p.org_id = $1
       GROUP BY p.product_id, p.name, c.name, p.list_price ORDER BY product`,
      [orgId],
    );
    const flatNames = new Set(flat.map((f) => String(f.product)));
    const listed = flat.filter((f) => String(f.product).includes(";"));
    if (listed.length) differences.push(`${listed.length} "products" in the flat sheet are really lists, for example "${listed[0]?.product}".`);
    for (const p of normalized) {
      if (!flatNames.has(String(p.product)) && p.times_sold === 0) {
        differences.push(`${p.product} is in the catalog but was never sold, so the flat sheet has nowhere to record it (insert anomaly).`);
      }
      if (p.times_sold === 1) {
        differences.push(`${p.product} was sold on only one order line: delete that order from the flat sheet and the product, its category and its price are gone too (delete anomaly).`);
      }
    }
    differences.push(`Distinct product names: flat ${flat.length}, products table ${normalized.length}.`);
  } else {
    flat = await query<ResultRow>(
      `SELECT left(order_date, 7) AS month, round(sum(quantity::numeric * unit_price::numeric), 2)::float8 AS revenue,
              count(*)::int AS rows_counted
       FROM staging.flat_sales WHERE org_id = $1 AND ${FLAT_NUMERIC}
       GROUP BY 1 ORDER BY 1`,
      [orgId],
    );
    normalized = await query<ResultRow>(
      `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
              round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
       FROM sales.orders AS o
       JOIN sales.order_items AS i ON i.org_id = $1 AND i.order_id = o.order_id
       WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
      [orgId],
    );
    for (const n of normalized) {
      const f = flat.find((r) => r.month === n.month);
      const gap = num(n.revenue) - num(f?.revenue);
      if (Math.abs(gap) > 0.005) differences.push(`${n.month}: flat ${money(num(f?.revenue))}, normalized ${money(num(n.revenue))} (flat is short by ${money(gap)}).`);
    }
    if (!differences.length) differences.push("Every month matches.");
  }

  return { topic, title: t.title, anomaly: t.anomaly, explanation: t.explanation, differences, flat, normalized };
}

// ---------------------------------------------------------------------------
// describe_schema
// ---------------------------------------------------------------------------

/** The tables the tools may describe. A fixed list: no table name ever comes from the model. */
export const TABLES = ["sales.customers", "sales.categories", "sales.products", "sales.orders", "sales.order_items", "sales.policy_documents", "sales.policy_passages", "staging.flat_sales"] as const;
export type TableName = (typeof TABLES)[number];

export async function describeSchema(query: Query, orgId: string, only?: TableName) {
  // One after another: they share one connection, which runs one query at a time.
  const columns = await query<{ tbl: string; name: string; type: string; nullable: boolean }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable
     FROM pg_attribute AS a
     JOIN pg_class AS c ON c.oid = a.attrelid
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('sales', 'staging') AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY tbl, a.attnum`,
  );
  const constraints = await query<{ tbl: string; kind: string; def: string }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, con.contype::text AS kind, pg_get_constraintdef(con.oid) AS def
     FROM pg_constraint AS con
     JOIN pg_class AS c ON c.oid = con.conrelid
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('sales', 'staging') AND con.contype IN ('p', 'f', 'u', 'c')
     ORDER BY tbl, con.contype, con.conname`,
  );
  const comments = await query<{ tbl: string; description: string | null }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, obj_description(c.oid, 'pg_class') AS description
     FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('sales', 'staging') AND c.relkind = 'r'`,
  );
  const counts = await query<{ tbl: string; rows: number }>(
    `SELECT 'sales.customers' AS tbl, count(*)::int AS rows FROM sales.customers WHERE org_id = $1
     UNION ALL SELECT 'sales.categories', count(*)::int FROM sales.categories WHERE org_id = $1
     UNION ALL SELECT 'sales.products', count(*)::int FROM sales.products WHERE org_id = $1
     UNION ALL SELECT 'sales.orders', count(*)::int FROM sales.orders WHERE org_id = $1
     UNION ALL SELECT 'sales.order_items', count(*)::int FROM sales.order_items WHERE org_id = $1
     UNION ALL SELECT 'sales.policy_documents', count(*)::int FROM sales.policy_documents WHERE org_id = $1
     UNION ALL SELECT 'sales.policy_passages', count(*)::int FROM sales.policy_passages WHERE org_id = $1
     UNION ALL SELECT 'staging.flat_sales', count(*)::int FROM staging.flat_sales WHERE org_id = $1`,
    [orgId],
  );

  const tables = TABLES.filter((t) => !only || t === only).map((table) => {
    const mine = constraints.filter((c) => c.tbl === table);
    const defs = (kind: string) => mine.filter((c) => c.kind === kind).map((c) => c.def);
    return {
      table,
      description: comments.find((c) => c.tbl === table)?.description ?? "",
      rowsInYourCompany: counts.find((c) => c.tbl === table)?.rows ?? 0,
      columns: columns.filter((c) => c.tbl === table).map(({ name, type, nullable }) => ({ name, type, nullable })),
      primaryKey: defs("p")[0] ?? "no primary key",
      foreignKeys: defs("f"),
      unique: defs("u"),
      checks: defs("c"),
    };
  });
  return { tables };
}
