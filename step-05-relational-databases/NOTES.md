# Step 05: Relational databases and normal forms with Neon

**Live MCP URL:** https://learn-mcp-step-05.farhankhanawan.workers.dev/mcp

## What I built

The step 04 server, copied as a new Worker (`learn-mcp-step-05`), now answers questions about sales instead of keeping notes. Sign-in, companies and roles still live in D1 (a new database, `learn-mcp-step-05-auth`). The sales data lives in Neon Postgres. The notes tools and their KV store are gone.

- **Data.** A year of made-up sales (2 December 2025 to 30 November 2026) for an invented distributor, "Demo Traders": 255 orders, 606 spreadsheet rows, PKR 4,902,040 in total. `scripts/make-flat-sales.ts` made it, with a few problems planted on purpose.
- **Migrations.** Five numbered SQL files in `db/migrations/`. `scripts/migrate.ts` applies each one once, in order, inside a transaction, and records its name and checksum. It refuses to run if a file that already ran was edited.
- **Tools, all read-only:**
  - `describe_schema`: tables, columns, keys and rules, and how many rows belong to the caller's company.
  - `answer_business_question`: ten named questions, each one fixed SQL query with parameters, for a chosen period.
  - `compare_designs`: the same question on the flat sheet and on the normalized tables, and why the answers differ.
  - `list_company_members`: from step 04, admins only.
- **Safety.** The model never sends SQL. The company comes from the verified token, never from tool input, and is parameter `$1` in every query that reads company data. Each call runs in a `READ ONLY` transaction with a 5-second limit, so Postgres itself refuses a write.

**Why `pg`:** it is the driver Neon recommends with Hyperdrive, which step 06 adds, so the queries won't change. Each tool call opens and closes its own connection, because a Worker keeps nothing in memory between requests.

## Tables, rows and keys

- A **table** holds one kind of thing (`customers`), and a **row** is one of them (Fresh Basket).
- A **primary key** names one row. Here it is always the company plus an id, such as `(org_id, order_id)`.
- A **foreign key** points at a row in another table. `orders (org_id, customer_id)` points at `customers`. Because `org_id` is in both, an order can't point at another company's customer.

## What was wrong with the flat sheet

Run on the dev branch against `staging.flat_sales` (the delete was rolled back):

| Anomaly | What I ran | What happened |
| --- | --- | --- |
| **Update** | Rows per city for Fresh Basket | Two cities: Lahore on 27 rows, Rawalpindi on 27 rows. The shop moved in June, and someone changed only some of the old rows. |
| **Insert** | Look for Olive Oil 1L, a new product nobody has bought yet | 0 rows. With no sale there is no row to write it on. |
| **Delete** | Delete order 1212, the only order with Saffron 1g | Saffron rows left: 0. Its name, category and price went with the order. |

In the normalized tables the same delete removes the order, but Saffron stays in `products`. Olive Oil is there too, with no sales.

## Normalizing, one form at a time

### 1NF: one value in each cell (`0002`)

- **Rule:** each cell holds one value, with no lists or repeating groups.
- **What broke it:** `product_name`, `category`, `unit_price` and `quantity` in six rows. Row 52 holds `Green Tea 250g; Black Tea 900g`, `450.00; 1350.00` and `11; 7`. Nobody can add up `450.00; 1350.00`.
- **Fix:** one row per product per order, with real types (date, integer, numeric). 606 rows became 612. Key: `(org_id, order_no, product_name)`.

### 2NF: facts depend on the whole key (`0003`)

- **Rule:** with a key made of several columns, every other column depends on all of it.
- **What broke it:** `order_date` and the customer columns depend only on `order_no`. `category` depends only on `product_name`.
- **Fix:** three tables: orders, products and order lines. `unit_price` and `quantity` depend on both the order and the product, so they stay on the line.

### 3NF: no fact depends on a non-key column (`0004`)

- **Rule:** every column describes the key, not another column.
- **What broke it:** in the orders table, `customer_name` and `customer_city` depend on `customer_email`, which is not the key. That chain is how one shop got two cities.
- **Fix:** a `customers` table with one row per shop. Where the old rows disagreed, the newest order won, so Fresh Basket is in Rawalpindi.
- `categories` also became a table, so each category name is written once and products point to it. This is a design choice; 3NF alone didn't need it.

### The copy kept on purpose

`order_items.unit_price` looks like a copy of `products.list_price`, but it is a different fact: the price on the day of the sale. Basmati Rice went from PKR 2,450 to 2,650 in July. If orders read the price from `products`, every old order would change.

## ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "is sold on"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "unique in a company"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "unique in a company"
    }
    products {
        text org_id PK, FK
        int product_id PK
        text name "unique in a company"
        int category_id FK
        numeric list_price "today's price"
    }
    orders {
        text org_id PK, FK
        int order_id PK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        int order_id PK, FK
        int line_no PK
        int product_id FK
        int quantity "more than 0"
        numeric unit_price "price on the day of sale"
    }
```

`org_id` is the company id from sign-in. Companies live in D1, so there is no foreign key to them from Neon.

## How to run it

It needs three Neon branches: `step-05` (the live Worker), `step-05-dev` (local work) and `step-05-test` (wiped and rebuilt by every test run). Their connection strings go in git-ignored files: see `.dev.vars.example`.

```bash
npm install
npm run auth:migrate:local        # sign-in tables, local D1
npm run db:migrate:dev            # sales tables, step-05-dev branch
npm run dev
node scripts/local-token.mjs you@example.com "a long test password"   # prints a token and the company id
npm run db:seed:dev -- <companyId>                                     # gives that company the demo sales
npm test
```

## Checks

- `npm run typecheck`: clean.
- `npm test`: 48 tests pass, three runs in a row, against a real Neon branch. Before each run the migrations are applied to a wiped branch, then run again to prove the second run does nothing.
- Revenue adds up to PKR 4,902,040 by month, category, customer and city, and matches the flat sheet added up separately in the test.
- Tenant isolation: another company never sees a customer renamed in mine, a company id slipped into the arguments is ignored, and a company with no sales gets empty answers.
- Database rules: a quantity of -3, an order line pointing at another company's product, a second customer with the same email, and deleting a customer who has orders are all refused by Postgres.
- MCP Inspector CLI: `tools/list --strict` has no errors or warnings.

## Known limits

- The Worker signs in to Neon as the database owner. The read-only transaction stops writes, but step 06 should give it a role with fewer rights and add row-level security.
- Every call opens a new connection, so the first one after a quiet time is slow. Hyperdrive (step 06) fixes that.
- The demo sales stop in November 2026, so "last month" will be empty later on. Each answer says which dates the data covers.

## Connected clients

Tested on 17 December 2026 with the step 04 connector switched off. The tool calls below come from the Worker's logs, not from what the apps said.

| Question | Tool called by both | Answer in both |
| --- | --- | --- |
| Explain my sales database | `describe_schema` | 5 sales tables plus the old flat sheet |
| Top 3 products last month | `answer_business_question` | Basmati Rice 79,500, Black Tea 58,000, Sunflower Oil 54,400 |
| Top 3 customers last month | `answer_business_question` | Bismillah Mart 74,320, Kausar Cash and Carry 58,330, City Super Store 57,240 |
| Who stopped ordering in the last 3 months | `answer_business_question` | Quick Mart, last order 14 May 2026 |
| Why two cities for Fresh Basket | `compare_designs` | Lahore on 27 rows and Rawalpindi on 27 in the flat sheet, only Rawalpindi in `customers` |

- **Claude** (claude.ai): 5 questions, 5 tool calls. Screenshots `claude.png`, `claude-2.png`, `claude-3.png`.
- **ChatGPT**: 5 questions, 5 tool calls. Screenshots `chatgpt.png` to `chatgpt-4.png`.
- `list_company_members` was not called in this round.
- **Found in the live logs:** every healthy call also logged "This socket has been closed", because closing our own connection was reported as an error. The answers were right, but real errors would have been hard to spot. `src/db.ts` now logs only a connection that drops before we close it.

## Reflection

- What I learned: each fact should be stored in one place. The flat sheet repeated a shop's city on every row, so when the shop moved, one shop ended up with two cities. The price on an order line is different: it is the price on the day of sale, so it must stay there.
- What was hard and how I got past it: setting up Neon with three branches and keeping each connection string out of Git; I worked through it one step at a time and checked each branch before using it. The live logs also showed an error on every good call; it was our own connection closing, so we fixed what gets logged and deployed again.
- What I will learn next on my own: connection pooling with Hyperdrive and row-level security (book chapter 19), before step 06.
