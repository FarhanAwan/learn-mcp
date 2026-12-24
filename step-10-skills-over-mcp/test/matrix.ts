// The data matrix: act as one company and try every table and every tool. It
// returns a list of problems instead of failing at the first one, so the same code
// can also be run against a planted bug, to prove that it would be caught.
import type { Query } from "../src/db";
import { codeOf } from "./db";
import { type Company, labelOf, type Route, tracesOf } from "./routes";

export const BUSINESS_TABLES = ["sales.customers", "sales.categories", "sales.products", "sales.orders", "sales.order_items", "sales.company_settings", "sales.policy_documents", "sales.policy_passages", "sales.company_playbook"] as const;
export const ALL_TABLES = [...BUSINESS_TABLES, "staging.flat_sales"] as const;

/** Runs queries as the connector role for a company (null: no company set), then undoes them. */
export type AsCompany = <T>(orgId: string | null, work: (query: Query) => Promise<T>) => Promise<T>;

const attempt = async (as: AsCompany, orgId: string | null, text: string, params: unknown[]): Promise<{ rows: number } | { refused: string }> => {
  try {
    return { rows: (await as(orgId, (query) => query(text, params))).length };
  } catch (err) {
    return { refused: codeOf(err) };
  }
};

// One new, valid row per table for a company. Its keys point at rows that company really has.
const NEW_ROW: Record<(typeof BUSINESS_TABLES)[number], string> = {
  "sales.customers": "(org_id, name, email, city) VALUES ($1, 'Planted', 'planted@example.com', 'X')",
  "sales.categories": "(org_id, name) VALUES ($1, 'Planted')",
  "sales.products": "(org_id, name, category_id, list_price) VALUES ($1, 'Planted', 900, 1)",
  "sales.orders": "(org_id, customer_id, order_date) VALUES ($1, 900, '2026-01-01')",
  "sales.order_items": "(org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, 900001, 77, 901, 1, 1)",
  // One row per company, so "insert" here is the same upsert the settings tool does.
  "sales.company_settings": "(org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'USD', 1, 1) ON CONFLICT (org_id) DO UPDATE SET currency = 'USD'",
  "sales.policy_documents": "(org_id, document_id, title) VALUES ($1, 'planted.md', 'Planted')",
  "sales.company_playbook": "(org_id, sign_off_steps) VALUES ($1, '{Planted}') ON CONFLICT (org_id) DO UPDATE SET sign_off_steps = '{Planted}'",
  // Every test company has a marker.md document (test/routes.ts).
  "sales.policy_passages": "(org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'marker.md', 99, 'Planted', array_fill(0.01::real, ARRAY[1024])::vector, 'test-hash-v1')",
};
const NO_ROW_SECURITY = "42501"; // "new row violates row-level security policy", and also "permission denied"

/** Every table, as each company, as nobody, and against the other company. No query here has a WHERE org_id to lean on. */
export async function tableMatrix(as: AsCompany, me: Company, other: Company): Promise<string[]> {
  const problems: string[] = [];
  const want = (ok: boolean, what: string, got: unknown) => {
    if (!ok) problems.push(`${what} (got ${JSON.stringify(got)})`);
  };
  for (const table of ALL_TABLES) {
    const seen = await as(me.orgId, (query) => query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`));
    want(seen.length === 1 && seen[0]?.org_id === me.orgId, `${table}: SELECT with no WHERE shows only my company`, seen.length === 1 ? "another company" : `${seen.length} companies`);
    const nobody = await attempt(as, null, `SELECT org_id FROM ${table} LIMIT 1`, []);
    want("rows" in nobody && nobody.rows === 0, `${table}: no company set sees no rows`, nobody);
  }
  for (const table of BUSINESS_TABLES) {
    const mine = await attempt(as, me.orgId, `INSERT INTO ${table} ${NEW_ROW[table]} RETURNING org_id`, [me.orgId]);
    want("rows" in mine && mine.rows === 1, `${table}: I can insert my own row`, mine);
    const theirs = await attempt(as, me.orgId, `INSERT INTO ${table} ${NEW_ROW[table]}`, [other.orgId]);
    want("refused" in theirs && theirs.refused === NO_ROW_SECURITY, `${table}: inserting a row for another company is refused`, theirs);
    const moved = await attempt(as, me.orgId, `UPDATE ${table} SET org_id = $1`, [other.orgId]);
    want("refused" in moved && moved.refused === NO_ROW_SECURITY, `${table}: handing my rows to another company is refused`, moved);
    const updated = await attempt(as, me.orgId, `UPDATE ${table} SET org_id = org_id WHERE org_id = $1 RETURNING org_id`, [other.orgId]);
    want("rows" in updated && updated.rows === 0, `${table}: updating another company's rows changes nothing`, updated);
    const deleted = await attempt(as, me.orgId, `DELETE FROM ${table} WHERE org_id = $1 RETURNING org_id`, [other.orgId]);
    // Settings and the playbook can't be deleted at all: the connector doesn't have the right.
    want("rows" in deleted ? deleted.rows === 0 : deleted.refused === NO_ROW_SECURITY, `${table}: deleting another company's rows deletes nothing`, deleted);
    const nobody = await attempt(as, null, `INSERT INTO ${table} ${NEW_ROW[table]}`, [me.orgId]);
    want("refused" in nobody && nobody.refused === NO_ROW_SECURITY, `${table}: with no company set, a write is refused`, nobody);
  }
  return problems;
}

/** Every tool, as one company: its own rows are there, and nothing of the other company's. */
export async function routeMatrix(answer: (route: Route, me: Company) => Promise<unknown>, routes: Route[], me: Company, other: Company): Promise<string[]> {
  const problems: string[] = [];
  for (const route of routes) {
    let result: string;
    try {
      result = JSON.stringify(await answer(route, me));
    } catch (err) {
      problems.push(`${labelOf(route, me)}: failed with ${codeOf(err)}`);
      continue;
    }
    if (!result.includes(route.shows(me))) problems.push(`${labelOf(route, me)}: my own rows are missing`);
    const leaked = tracesOf(other).filter((trace) => result.includes(trace));
    if (leaked.length) problems.push(`${labelOf(route, me)}: shows another company's rows`);
  }
  return problems;
}
