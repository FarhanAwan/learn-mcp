// Every way a tool can read or write business data, in one list, so the data
// matrix (matrix.test.ts) and the query check (query-check.test.ts) try them all.
// matrix.test.ts fails if a tool is missing here, so a new tool can't be forgotten.
import type { Query } from "../src/db";
import { orderFormLists } from "../src/order-form";
import { createOrder, getOrder, listOrders, salesSummary } from "../src/orders";
import { readPlaybook, savePlaybook } from "../src/playbook";
import { answerQuestion, compareDesigns, dataRange, describeSchema, type QuestionName, QUESTION_NAMES, type DateRange, resolvePeriod, TOPIC_NAMES } from "../src/sales";
import { readSettings, saveSettings } from "../src/settings";
import { testEmbedder, thresholdsFor } from "../src/embed";
import { splitDocument, textToEmbed } from "../src/passages";
import { citeOrAbstain, nearestPassages, nearestProducts, productsToEmbed, productText, saveProductEmbeddings, savePolicyDocument } from "../src/policies";
import { asOwner, BINDING, type OwnerDatabase, seedCompany, sql } from "./db";

/** The sample policies, by path (policies/<set>/<document>.md). Vite reads them in at build time. */
export const POLICY_FILES = (import.meta as unknown as { glob: (pattern: string, options: object) => Record<string, string> }).glob("../policies/*/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Store a set of documents for a company with the test embedder, as `npm run embed` does with the real model. */
export async function loadPolicies(orgId: string, which: OwnerDatabase, documents: { documentId: string; text: string }[]) {
  for (const { documentId, text } of documents) {
    const doc = splitDocument(documentId, text);
    const vectors = await testEmbedder.embed(doc.passages.map((p) => textToEmbed(doc.title, p)));
    await asOwner(orgId, which, (query) => savePolicyDocument(query, orgId, doc, vectors, testEmbedder.model));
  }
}

/** One policy set from policies/ (for example company-a), for a company. */
export const loadPolicySet = (orgId: string, which: OwnerDatabase, set: string) =>
  loadPolicies(
    orgId,
    which,
    Object.entries(POLICY_FILES)
      .filter(([path]) => path.includes(`/policies/${set}/`))
      .map(([path, text]) => ({ documentId: path.split("/").pop() ?? "", text })),
  );

/** Embed every product description of a company with the test embedder. */
export async function embedProducts(orgId: string, which: OwnerDatabase) {
  const products = await asOwner(orgId, which, (query) => productsToEmbed(query, orgId, testEmbedder.model));
  const vectors = await testEmbedder.embed(products.map(productText));
  await asOwner(orgId, which, (query) => saveProductEmbeddings(query, orgId, products.map((p, i) => ({ productId: p.productId, vector: vectors[i] ?? [] })), testEmbedder.model));
}

/** A rule only this company has, so a search that leaks shows the other company's mark. */
export const markerDocument = (mark: string) => ({ documentId: "marker.md", text: `# Marker\n\n1. ${mark} customers get free delivery on Fridays.\n` });
const THRESHOLDS = thresholdsFor(testEmbedder.model);

export type Company = { orgId: string; database: string; mark: string; year: string; extraOrders: number; threshold: number };

/**
 * Two companies with the same demo data and the SAME ids, so a join that forgets
 * the company mixes them up at once. Each also gets rows only it has: names that
 * start with its mark, orders in a year of its own, and a different number of them.
 */
export async function makeCompany(orgId: string, mark: string, year: string, extraOrders: number, which: OwnerDatabase = "shared"): Promise<Company> {
  await seedCompany(orgId, which);
  await sql("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 900, $2::text || ' Shop', lower($2::text) || '@example.com', $2::text || ' City')", [orgId, mark], which);
  await sql("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 900, $2::text || ' Category')", [orgId, mark], which);
  await sql(
    "INSERT INTO sales.products (org_id, product_id, name, category_id, list_price, description) VALUES ($1, 900, $2::text || ' Product', 900, 777.77, 'A special ' || $2::text || ' gadget for testing.'), ($1, 901, $2::text || ' Unsold', 900, 10, NULL)",
    [orgId, mark],
    which,
  );
  for (let i = 1; i <= extraOrders; i++) {
    await sql("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, 900, $3::date)", [orgId, 900_000 + i, `${year}-0${i}-15`], which);
    await sql("INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 1, 900, 1, $3)", [orgId, 900_000 + i, i === 1 ? 555.55 : 777.77], which);
    await sql(
      `INSERT INTO staging.flat_sales (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       VALUES ($1, $2::int, $2::int::text, $3, $4::text || ' Shop', lower($4::text) || '@example.com', $4::text || ' City' || $5::text, $4::text || ' Product', $4::text || ' Category', '777.77', '1')`,
      [orgId, 900_000 + i, `${year}-0${i}-15`, mark, i],
      which,
    );
  }
  const threshold = Number(year) * 100 + 0.25;
  await sql("INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'PKR', 7, $2)", [orgId, threshold], which);
  await sql("INSERT INTO sales.company_playbook (org_id, monthly_revenue_target, product_terms, sign_off_steps) VALUES ($1, $2, array[$3::text || ' Product: minimum 5 units'], array[$3::text || ' manager approves'])", [orgId, threshold, mark], which);
  // The same policies for every test company (a join or filter that forgets the
  // company then returns the rule twice), plus one rule only this company has.
  await loadPolicies(orgId, which, [markerDocument(mark)]);
  await loadPolicySet(orgId, which, "company-a");
  await embedProducts(orgId, which);
  // A company in the "planted" database is reached only by the owner, never through the router.
  return { orgId, database: which === "planted" ? "" : BINDING[which], mark, year, extraOrders, threshold };
}

/** Text that appears only in this company's answers. */
export const tracesOf = (c: Company) => [c.mark, `${c.year}-`, c.mark.toLowerCase(), String(c.threshold)];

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

// The order form (step 09): empty, and with what the model already knows filled in.
const formRoute = (prefill: (c: Company) => { customer?: string; items?: { product: string; quantity: number }[] }): Route => ({
  tool: "open_order_form",
  args: prefill,
  run: (query, c) => orderFormLists(query, c.orgId, prefill(c)),
  // A row of the customer list, not just the name: a name that isn't found is repeated in
  // notFound, so the name alone would prove nothing.
  shows: (c) => `"value":"${c.mark} Shop"`,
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
  {
    tool: "get_order",
    // Both companies have an order with this number: each must get its own.
    args: () => ({ orderId: 900_001 }),
    run: (query, c) => getOrder(query, c.orgId, 900_001),
    shows: (c) => c.mark,
  },
  {
    tool: "get_company_settings",
    args: () => ({}),
    run: (query, c) => readSettings(query, c.orgId),
    shows: (c) => String(c.threshold),
  },
  {
    tool: "update_company_settings",
    args: () => ({ currency: "PKR" }),
    run: (query, c) => saveSettings(query, c.orgId, { currency: "PKR" }),
    shows: (c) => String(c.threshold),
    writes: true,
  },
  {
    tool: "get_company_playbook",
    args: () => ({}),
    run: (query, c) => readPlaybook(query, c.orgId),
    shows: (c) => c.mark,
  },
  {
    tool: "update_company_playbook",
    args: () => ({ monthlyOrdersTarget: 12 }),
    run: (query, c) => savePlaybook(query, c.orgId, { monthlyOrdersTarget: 12 }),
    shows: (c) => c.mark,
    writes: true,
  },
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
  formRoute(() => ({})),
  formRoute((c) => ({ customer: `${c.mark} Shop`, items: [{ product: `${c.mark} Product`, quantity: 2 }] })),
  {
    tool: "create_order",
    args: (c) => ({ customer: `${c.mark} Shop`, items: [{ product: `${c.mark} Product`, quantity: 2 }] }),
    run: (query, c) => createOrder(query, c.orgId, { customer: `${c.mark} Shop`, items: [{ product: `${c.mark} Product`, quantity: 2 }] }),
    shows: (c) => c.mark,
    writes: true,
  },
];

// Search by meaning (step 08): the same maths as the tools, with the test embedder.
const policyQuestion = (c: Company) => `Which ${c.mark} customers get free delivery on Fridays?`;
const productRequest = (c: Company) => `a special ${c.mark} gadget`;
const markerTwo = (c: Company) => ({ document: "marker-two.md", text: `# ${c.mark} notes\n\n1. ${c.mark} orders are packed in blue boxes.\n` });
ROUTES.push(
  {
    tool: "search_sales_policy",
    args: (c) => ({ question: policyQuestion(c) }),
    run: async (query, c) => {
      const [vector] = await testEmbedder.embed([policyQuestion(c)]);
      return citeOrAbstain(await nearestPassages(query, c.orgId, vector ?? [], testEmbedder.model, 3), THRESHOLDS.policy);
    },
    shows: (c) => c.mark,
  },
  {
    tool: "find_products",
    args: (c) => ({ request: productRequest(c), limit: 5 }),
    run: async (query, c) => {
      const [vector] = await testEmbedder.embed([productRequest(c)]);
      return citeOrAbstain(await nearestProducts(query, c.orgId, vector ?? [], testEmbedder.model, 5), THRESHOLDS.product);
    },
    shows: (c) => c.mark,
  },
  {
    tool: "add_policy_document",
    args: (c) => markerTwo(c),
    run: async (query, c) => {
      const doc = splitDocument(markerTwo(c).document, markerTwo(c).text);
      const vectors = await testEmbedder.embed(doc.passages.map((p) => textToEmbed(doc.title, p)));
      return savePolicyDocument(query, c.orgId, doc, vectors, testEmbedder.model);
    },
    shows: (c) => c.mark,
    writes: true,
  },
);

export const labelOf = (r: Route, c: Company) => `${r.tool} ${JSON.stringify(r.args(c))}`;

/** The tools that touch no business table, only the sign-in database. */
export const PEOPLE_TOOLS = ["invite_member", "list_company_members", "list_my_companies", "remove_member"];
