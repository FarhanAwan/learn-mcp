// The lists behind the order form: this company's customers and products, and what
// the model already knows about the order. Read only: nothing is saved here.
//
// The same two guards as everywhere else: $1 is ALWAYS the caller's company and
// every table filters on it, and forTenant() has the company set, so row-level
// security filters again.

import type { z } from "zod";
import type { Query } from "./db";
import type { OrderFormData } from "./outputs";

/** Names per list. The answer also goes to the model, so it stays small: a longer list can be typed instead. */
export const FORM_LIST_LIMIT = 100;

type FormLists = Omit<z.infer<typeof OrderFormData>, "currency" | "today">;
type Customer = FormLists["customers"][number];
type Product = FormLists["products"][number];
export type Prefill = { customer?: string; items?: { product: string; quantity: number }[] };

// Two customers may share a name. create_order then wants the email, so only
// those rows show one; everybody else's email stays in the database.
const CUSTOMERS = `
  SELECT name, city, CASE WHEN count(*) OVER (PARTITION BY lower(name)) > 1 THEN email ELSE name END AS value,
         email, (count(*) OVER ())::int AS total
  FROM sales.customers WHERE org_id = $1`;

export async function orderFormLists(query: Query, orgId: string, wanted: Prefill, limit = FORM_LIST_LIMIT): Promise<FormLists> {
  const customerRows = await query<Customer & { total: number }>(`SELECT value, name, city, total FROM (${CUSTOMERS}) AS c ORDER BY lower(name), value LIMIT $2`, [orgId, limit]);
  const productRows = await query<Product & { total: number }>(
    `SELECT name, list_price::float8 AS price, (count(*) OVER ())::int AS total FROM sales.products WHERE org_id = $1 ORDER BY lower(name), name LIMIT $2`,
    [orgId, limit],
  );
  const customers = customerRows.map(({ value, name, city }) => ({ value, name, city }));
  const products = productRows.map(({ name, price }) => ({ name, price }));
  const notFound: string[] = [];

  // What the model passed is only a wish: keep it if it names exactly one row of
  // this company, otherwise say so and let the person choose.
  let customer: string | null = null;
  if (wanted.customer) {
    const found = await query<Customer>(`SELECT value, name, city FROM (${CUSTOMERS}) AS c WHERE lower(name) = lower($2) OR email = lower($2) LIMIT 2`, [orgId, wanted.customer]);
    if (found.length === 1 && found[0]) {
      customer = found[0].value;
      if (!customers.some((c) => c.value === customer)) customers.push(found[0]);
    } else notFound.push(wanted.customer);
  }
  const items: { product: string; quantity: number }[] = [];
  if (wanted.items?.length) {
    const found = await query<Product>(`SELECT name, list_price::float8 AS price FROM sales.products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`, [
      orgId,
      wanted.items.map((i) => i.product.toLowerCase()),
    ]);
    for (const { product, quantity } of wanted.items) {
      const same = found.filter((p) => p.name.toLowerCase() === product.toLowerCase());
      const match = same.find((p) => p.name === product) ?? (same.length === 1 ? same[0] : undefined);
      if (!match) notFound.push(product);
      else if (!items.some((i) => i.product === match.name)) {
        items.push({ product: match.name, quantity });
        if (!products.some((p) => p.name === match.name)) products.push(match);
      }
    }
  }
  return {
    customers,
    products,
    notListed: { customers: Math.max(0, (customerRows[0]?.total ?? 0) - customers.length), products: Math.max(0, (productRows[0]?.total ?? 0) - products.length) },
    prefill: { customer, items },
    notFound,
  };
}
