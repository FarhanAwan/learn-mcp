// Writes db/migrations/0001_staging_flat_sales.sql: a year of made-up sales for
// "Demo Traders", a small grocery distributor, as ONE flat spreadsheet table.
// It was run once to create that migration; a migration never changes after it
// has run, so don't re-run this to "refresh" the data. Kept so anyone can see
// how the data was made (seeded random numbers, so it always gives the same file).
//
//   node scripts/make-flat-sales.ts
//
// The flat sheet copies the customer's name, email and city and the product's
// name, category and price onto every order line, the way a real export does.
// A few problems are planted on purpose, so the normal forms have work to do:
//   - Fresh Basket moved from Lahore to Rawalpindi in June 2026, and someone
//     updated only some of its old rows (an update anomaly: two cities).
//   - Six rows hold two products in one cell, "A; B" (breaks first normal form).
//   - Saffron 1g was sold only once (delete that order and the product is gone).
//   - Basmati Rice and Black Tea changed price during the year (why order lines
//     keep the price of the day: a copy on purpose).
//   - Quick Mart stopped ordering in May; Noor Super Market started in August.
// Every name is invented; emails use example.com, which can never be a real inbox.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ORG = "demo"; // the demo company's id; never a real company's id from the sign-in database

// A tiny seeded random number generator (mulberry32), so the file is the same every run.
let seed = 20261211;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;

type Customer = { name: string; email: string; city: string; perMonth: number; from?: string; until?: string };
const customers: Customer[] = [
  { name: "Al-Madina Store", email: "orders@almadina-store.example.com", city: "Lahore", perMonth: 2 },
  { name: "Bismillah Mart", email: "buying@bismillah-mart.example.com", city: "Karachi", perMonth: 2 },
  { name: "City Super Store", email: "purchase@citysuper.example.com", city: "Islamabad", perMonth: 2 },
  { name: "Fresh Basket", email: "hello@freshbasket.example.com", city: "Lahore", perMonth: 2 },
  { name: "Green Valley Grocers", email: "accounts@greenvalley.example.com", city: "Peshawar", perMonth: 1 },
  { name: "Hamza General Store", email: "hamza.store@example.com", city: "Multan", perMonth: 1 },
  { name: "Iqbal Traders", email: "iqbal.traders@example.com", city: "Faisalabad", perMonth: 1 },
  { name: "Kausar Cash and Carry", email: "orders@kausar-cc.example.com", city: "Karachi", perMonth: 3 },
  { name: "Khyber Mart", email: "khyber.mart@example.com", city: "Peshawar", perMonth: 1 },
  { name: "Lucky Store", email: "lucky.store@example.com", city: "Hyderabad", perMonth: 1 },
  { name: "Model Town Mart", email: "mtm@example.com", city: "Lahore", perMonth: 1 },
  { name: "Noor Super Market", email: "noor.market@example.com", city: "Quetta", perMonth: 2, from: "2026-08" },
  { name: "Pak Grocery", email: "pakgrocery@example.com", city: "Sialkot", perMonth: 1 },
  { name: "Quick Mart", email: "quick.mart@example.com", city: "Islamabad", perMonth: 1, until: "2026-05" },
];

type Product = { name: string; category: string; price: number; qty: [number, number]; weight: number };
const products: Product[] = [
  { name: "Basmati Rice 5kg", category: "Rice and Flour", price: 2450, qty: [2, 10], weight: 5 },
  { name: "Sella Rice 5kg", category: "Rice and Flour", price: 2100, qty: [2, 8], weight: 3 },
  { name: "Wheat Flour 10kg", category: "Rice and Flour", price: 1550, qty: [3, 12], weight: 5 },
  { name: "Sunflower Oil 5L", category: "Cooking Oil", price: 3200, qty: [2, 8], weight: 4 },
  { name: "Canola Oil 5L", category: "Cooking Oil", price: 3400, qty: [1, 6], weight: 2 },
  { name: "Banaspati Ghee 1kg", category: "Cooking Oil", price: 620, qty: [5, 20], weight: 3 },
  { name: "Green Tea 250g", category: "Beverages", price: 450, qty: [3, 12], weight: 3 },
  { name: "Black Tea 900g", category: "Beverages", price: 1350, qty: [3, 12], weight: 5 },
  { name: "Mango Juice 1L", category: "Beverages", price: 280, qty: [12, 48], weight: 3 },
  { name: "Red Chilli Powder 200g", category: "Spices", price: 260, qty: [6, 24], weight: 3 },
  { name: "Turmeric Powder 200g", category: "Spices", price: 210, qty: [6, 24], weight: 2 },
  { name: "Garam Masala 100g", category: "Spices", price: 340, qty: [6, 18], weight: 2 },
  { name: "Salted Crisps 50g", category: "Snacks", price: 60, qty: [24, 96], weight: 3 },
  { name: "Nimko Mix 400g", category: "Snacks", price: 380, qty: [6, 24], weight: 2 },
  { name: "Dish Wash Liquid 1L", category: "Household", price: 450, qty: [3, 12], weight: 2 },
  { name: "Laundry Powder 1kg", category: "Household", price: 520, qty: [3, 12], weight: 2 },
];

// Price changes during the year: the catalog price from a date onward.
function priceOn(product: Product, date: string): number {
  if (product.name === "Basmati Rice 5kg" && date >= "2026-07-01") return 2650;
  if (product.name === "Black Tea 900g" && date >= "2026-02-01") return 1450;
  return product.price;
}

function weightedProduct(exclude: Set<string>): Product {
  const pool = products.filter((p) => !exclude.has(p.name));
  const total = pool.reduce((sum, p) => sum + p.weight, 0);
  let roll = random() * total;
  for (const p of pool) {
    roll -= p.weight;
    if (roll < 0) return p;
  }
  return pool[pool.length - 1] as Product;
}

// One order: a customer, a date and 1 to 4 different products.
type Line = { product: Product; qty: number; price: number };
type Order = { no: number; date: string; customer: Customer; lines: Line[] };
const drafts: Omit<Order, "no">[] = [];

const months: string[] = [];
for (let i = 0; i < 12; i++) {
  const d = new Date(Date.UTC(2025, 11 + i, 1));
  months.push(d.toISOString().slice(0, 7));
}
for (const month of months) {
  // Ramadan (about 18 Feb to 19 Mar 2026) and the run-up to Eid: shops stock up.
  const busy = month === "2026-02" || month === "2026-03";
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  for (const customer of customers) {
    if (customer.from && month < customer.from) continue;
    if (customer.until && month > customer.until) continue;
    let count = customer.perMonth + (random() < 0.35 ? 1 : 0) - (random() < 0.25 ? 1 : 0);
    if (busy && random() < 0.6) count += 1;
    for (let k = 0; k < count; k++) {
      const date = `${month}-${String(between(1, daysInMonth)).padStart(2, "0")}`;
      const used = new Set<string>();
      const lines: Line[] = [];
      const size = pick([1, 2, 2, 2, 3, 3, 4]);
      for (let j = 0; j < size; j++) {
        const product = weightedProduct(used);
        used.add(product.name);
        lines.push({ product, qty: between(...product.qty), price: priceOn(product, date) });
      }
      drafts.push({ date, customer, lines });
    }
  }
}

// The one and only Saffron sale, added to a City Super Store order in October.
const saffron: Product = { name: "Saffron 1g", category: "Spices", price: 1200, qty: [5, 5], weight: 0 };
const octoberOrder = drafts.find((o) => o.customer.name === "City Super Store" && o.date.startsWith("2026-10"));
if (!octoberOrder) throw new Error("No October order for City Super Store to add Saffron to.");
octoberOrder.lines.push({ product: saffron, qty: 5, price: 1200 });

// Order numbers follow the date, like a real order book.
drafts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
const orders: Order[] = drafts.map((o, i) => ({ ...o, no: 1001 + i }));

// Fresh Basket's city: Lahore before June, Rawalpindi from June, except that two
// old orders were also edited to Rawalpindi when someone half-fixed the sheet.
const freshOld = orders.filter((o) => o.customer.name === "Fresh Basket" && o.date < "2026-06-01");
const halfFixed = new Set([freshOld[3]?.no, freshOld[7]?.no].filter((n): n is number => n !== undefined));
function cityFor(order: Order): string {
  if (order.customer.name !== "Fresh Basket") return order.customer.city;
  return order.date >= "2026-06-01" || halfFixed.has(order.no) ? "Rawalpindi" : "Lahore";
}

// Six orders with two or more lines get their first two lines squeezed into one
// spreadsheet row: "Green Tea 250g; Black Tea 900g", with matching "; " lists
// in the category, price and quantity cells.
const multi = orders.filter((o) => o.lines.length >= 2 && o !== octoberOrder);
const squeezed = new Set([0, 9, 18, 27, 36, 45].map((i) => multi[i * 2]?.no).filter((n): n is number => n !== undefined));
if (squeezed.size !== 6) throw new Error("Not enough multi-line orders to squeeze.");

type Row = [string, string, string, string, string, string, string, string, string];
const rows: Row[] = [];
for (const order of orders) {
  const head = [String(order.no), order.date, order.customer.name, order.customer.email, cityFor(order)] as const;
  const lines = [...order.lines];
  if (squeezed.has(order.no)) {
    const [a, b] = lines.splice(0, 2) as [Line, Line];
    rows.push([
      ...head,
      `${a.product.name}; ${b.product.name}`,
      `${a.product.category}; ${b.product.category}`,
      `${a.price.toFixed(2)}; ${b.price.toFixed(2)}`,
      `${a.qty}; ${b.qty}`,
    ]);
  }
  for (const line of lines) {
    rows.push([...head, line.product.name, line.product.category, line.price.toFixed(2), String(line.qty)]);
  }
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const values = rows.map((r, i) => `  (${quote(ORG)}, ${i + 1}, ${r.map(quote).join(", ")})`).join(",\n");
let totalPaisa = 0;
for (const o of orders) for (const l of o.lines) totalPaisa += Math.round(l.price * 100) * l.qty;

const sql = `-- 0001: the flat sales spreadsheet, loaded as it arrived.
--
-- One row per order line. Every row repeats the customer's name, email and city
-- and the product's name, category and price, the way an export from a sales
-- spreadsheet does. Every column is text, because that is what the sheet gives
-- us: nothing checks that a price is a number or a date is a date. That is the
-- point: this table shows what goes wrong before the design is normalized.
--
-- Data: a year of made-up sales (Dec 2025 to Nov 2026) for the demo company
-- "Demo Traders" (org_id '${ORG}'), written by scripts/make-flat-sales.ts.
-- ${orders.length} orders, ${rows.length} rows, total sales PKR ${(totalPaisa / 100).toFixed(2)}.
--
-- org_id says which company the rows belong to (the company from step 4's
-- sign-in). row_no is the spreadsheet's row number. Together they are the key,
-- so another company's copy of the sheet can't clash with this one.

CREATE SCHEMA staging;
COMMENT ON SCHEMA staging IS 'Raw data as it arrived, before it is cleaned and normalized.';

CREATE TABLE staging.flat_sales (
  org_id         text    NOT NULL,
  row_no         integer NOT NULL,
  order_no       text,
  order_date     text,
  customer_name  text,
  customer_email text,
  customer_city  text,
  product_name   text,
  category       text,
  unit_price     text,
  quantity       text,
  PRIMARY KEY (org_id, row_no)
);
COMMENT ON TABLE staging.flat_sales IS 'The flat sales spreadsheet as it arrived: one row per order line, customer and product details copied onto every row, everything as text. Kept to compare with the normalized design.';

INSERT INTO staging.flat_sales
  (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
VALUES
${values};
`;

// .href: a plain string, because the Workers and Node URL types differ in this project.
writeFileSync(fileURLToPath(new URL("../db/migrations/0001_staging_flat_sales.sql", import.meta.url).href), sql);
console.log(`Wrote ${rows.length} rows (${orders.length} orders), total PKR ${(totalPaisa / 100).toFixed(2)}.`);
