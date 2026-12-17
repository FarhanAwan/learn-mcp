// Every way a tool can read or write business data, in one list, so the data
// matrix (matrix.test.ts) and the query check (query-check.test.ts) try them all.
// matrix.test.ts fails if a tool is missing here, so a new tool can't be forgotten.
import type { Query } from "../src/db";
import { createOrder, listOrders, salesSummary } from "../src/orders";
import { answerQuestion, compareDesigns, dataRange, describeSchema, type QuestionName, QUESTION_NAMES, type DateRange, resolvePeriod, TOPIC_NAMES } from "../src/sales";
import { seedCompany, sql } from "./db";

export type Company = { orgId: string; mark: string; year: string; extraOrders: number };

/**
 * Two companies with the same demo data and the SAME ids, so a join that forgets
 * the company mixes them up at once. Each also gets rows only it has: names that
 * start with its mark, orders in a year of its own, and a different number of them.
 */
export async function makeCompany(orgId: string, mark: string, year: string, extraOrders: number): Promise<Company> {
  await seedCompany(orgId);
  await sql("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 900, $2::text || ' Shop', lower($2::text) || '@example.com', $2::text || ' City')", [orgId, mark]);
  await sql("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 900, $2::text || ' Category')", [orgId, mark]);
  await sql("INSERT INTO sales.products (org_id, product_id, name, category_id, list_price) VALUES ($1, 900, $2::text || ' Product', 900, 777.77), ($1, 901, $2::text || ' Unsold', 900, 10)", [orgId, mark]);
  for (let i = 1; i <= extraOrders; i++) {
    await sql("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, 900, $3::date)", [orgId, 900_000 + i, `${year}-0${i}-15`]);
    await sql("INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 1, 900, 1, $3)", [orgId, 900_000 + i, i === 1 ? 555.55 : 777.77]);
    await sql(
      `INSERT INTO staging.flat_sales (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       VALUES ($1, $2::int, $2::int::text, $3, $4::text || ' Shop', lower($4::text) || '@example.com', $4::text || ' City' || $5::text, $4::text || ' Product', $4::text || ' Category', '777.77', '1')`,
      [orgId, 900_000 + i, `${year}-0${i}-15`, mark, i],
    );
  }
  return { orgId, mark, year, extraOrders };
}

/** Text that appears only in this company's answers. */
export const tracesOf = (c: Company) => [c.mark, `${c.year}-`, c.mark.toLowerCase()];

export type Route = {
  tool: string;
  args: (c: Company) => Record<string, unknown>;
  run: (query: Query, c: Company) => Promise<unknown>;
  /** Text the company's own answer must contain, or the route isn't really reading its rows. */
  shows: (c: Company) => string;
  writes?: boolean;
};

const ALL: DateRange = resolvePeriod("all_time", new Date());
const QUIET = { from: "2026-06-01", to: "2026-11-30" };

const questionRoute = (name: QuestionName): Route => {
  // The marked customer ordered long ago, so it counts as inactive in this period.
  const period = name === "inactive_customers" ? { period: "custom", ...QUIET } : {};
  const range = name === "inactive_customers" ? resolvePeriod("custom", new Date(), QUIET.from, QUIET.to) : ALL;
  return {
    tool: "answer_business_question",
    args: () => ({ question: name, limit: 50, ...period }),
    run: async (query, c) => ({ covers: await dataRange(query, c.orgId), ...(await answerQuestion(query, c.orgId, name, range, 50)) }),
    shows: (c) => (name === "monthly_revenue" || name === "average_order_value" ? `"${c.year}-01"` : c.mark),
  };
};

const listRoute = (filters: (c: Company) => Record<string, string>, shows: (c: Company) => string): Route => ({
  tool: "list_orders",
  args: (c) => ({ ...filters(c), limit: 50 }),
  run: (query, c) => listOrders(query, c.orgId, filters(c), 50),
  shows,
});

export const ROUTES: Route[] = [
  {
    tool: "describe_schema",
    args: () => ({}),
    run: (query, c) => describeSchema(query, c.orgId),
    shows: (c) => `"rowsInYourCompany":${255 + c.extraOrders}`,
  },
  ...QUESTION_NAMES.map(questionRoute),
  ...TOPIC_NAMES.map(
    (topic): Route => ({
      tool: "compare_designs",
      args: () => ({ topic }),
      run: (query, c) => compareDesigns(query, c.orgId, topic),
      shows: (c) => (topic === "monthly_revenue" ? `"${c.year}-01"` : c.mark),
    }),
  ),
  listRoute((c) => ({ to: `${c.year}-12-31` }), (c) => c.mark),
  listRoute(() => ({ customer: "shop" }), (c) => c.mark),
  listRoute(() => ({ product: "only" }), (c) => c.mark),
  ...(["month", "product", "customer"] as const).map(
    (groupBy): Route => ({
      tool: "get_sales_summary",
      args: () => ({ groupBy, limit: 50 }),
      run: (query, c) => salesSummary(query, c.orgId, groupBy, ALL, 50),
      shows: (c) => (groupBy === "month" ? `"${c.year}-01"` : c.mark),
    }),
  ),
  {
    tool: "create_order",
    args: (c) => ({ customer: `${c.mark} Shop`, items: [{ product: `${c.mark} Product`, quantity: 2 }] }),
    run: (query, c) => createOrder(query, c.orgId, { customer: `${c.mark} Shop`, items: [{ product: `${c.mark} Product`, quantity: 2 }] }),
    shows: (c) => c.mark,
    writes: true,
  },
];

export const labelOf = (r: Route, c: Company) => `${r.tool} ${JSON.stringify(r.args(c))}`;
