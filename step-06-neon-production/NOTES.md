# Step 06: Neon in production

**Live MCP URL:** https://learn-mcp-step-06.farhankhanawan.workers.dev/mcp

Route: FDE Hackathon

Hours: total 4

## What I built

The step 05 server, copied as a new Worker (`learn-mcp-step-06`), can now page through orders, total sales and save a new order. Two separate guards keep each company's rows apart.

- **Own resources.** A new D1 sign-in database, a new secret, and Neon branches `step-06` (live), `step-06-dev` (local work) and `step-06-test` (wiped by every test run). Nothing from step 05 is shared.
- **Hyperdrive** sits between the Worker and Neon, with query caching off. The Worker holds no database password.
- **Two database roles.** The owner runs migrations. The Worker signs in as `sales_connector`, which can read and write sales rows but can't change the schema, skip row-level security or empty a table with `TRUNCATE`.
- **Row-level security** is enabled and forced on all six tables, for reading and for writing.
- **One way in.** Every tool reaches the database through `forTenant()` in `src/db.ts`. It opens a transaction, sets the company from the verified token, runs the queries and commits.

### New tools

| Tool | What it does |
| --- | --- |
| `list_orders` | Orders with their lines, newest first, 20 a page. Filters: dates, customer, product. |
| `get_sales_summary` | Totals by month, product or customer. It also says how much a short list leaves out. |
| `create_order` | Saves an order and its lines together, or nothing at all. |

`create_order` takes a customer, products and quantities, never a price. The database copies the price from the catalog, so the model can't invent one. A wrong name gets an answer the model can use: `No customer "Fresh Baskit" in your company. Did you mean "Fresh Basket"? Ask the user.`

## What each part is for

**Pooling.** Opening a Postgres connection takes several trips to the database. Hyperdrive keeps connections open near Neon and lends one out per transaction, like a bank that keeps its counters open instead of building one for each customer.

**Why the company is set per transaction.** The next customer at that counter may be another company. `set_config('app.tenant_id', $1, true)` is forgotten at the end of the transaction. With `false` it would stay on the connection for the next caller.

**Why query caching is off.** A cache remembers "this SQL with these parameters gave this answer". It doesn't see the company setting. If a query forgot its company filter, two companies could send exactly the same SQL, and the second would get the first one's rows from the cache, without row-level security ever running.

**Paging with a bookmark.** The cursor holds the last order's date and number. If a new order arrives while somebody is paging, nothing is skipped or shown twice. It also holds a fingerprint of the filters, so a bookmark from one search is refused in another.

## Which check catches which bug

I planted each bug in the real source, ran both checks and removed it.

- **Data matrix** (`test/matrix.test.ts`): acts as one company against every table and every tool, and looks for the other company's rows.
- **Query check** (`test/query-check.test.ts`): runs every tool's queries as a role that skips row-level security, on the test branch only. It also looks for a business table with no `org_id` filter.

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| 1. A policy on `customers` with `WITH CHECK (true)` | **Caught.** It could write a customer into another company, and write one with no company set. | Not caught: it tests the queries, not the policies. |
| 2. `list_orders` outside `forTenant()` | **Caught:** "my own rows are missing". No company was set, so the database returned nothing. | Not caught: the query's own filter was still right. |
| 3. `list_orders` with no `org_id` in its `WHERE` | **Not caught.** Row-level security hid the other company's rows, so every answer looked right. | **Caught** in three tests: "shows another company's rows". |

Bug 3 is why the query check exists. The filter and row-level security are two locks on one door: if one breaks, the other still holds, and nobody notices that only one is left.

Bug 2 was also a lesson. The matrix had to check that my own rows *are* there, not only that the other company's are missing, because an empty answer leaks nothing and looks safe.

## Gaps row-level security doesn't cover

- **Not found** is the same answer whether a customer doesn't exist or belongs to another company.
- **Keys** all include the company, so a "duplicate" error can't reveal another company's row.
- **Functions and views:** the connector can't reach any that would skip the policies. A test checks this in the database's own catalog.
- **`TRUNCATE`** ignores row-level security, so neither role may use it.
- **Logs** hold the tool, the company id, the outcome and the time. No rows, names or database messages.

## How to run it

The connection strings go in git-ignored files: see `.dev.vars.example`.

```bash
npm install
npm run auth:migrate:local        # sign-in tables, local D1
npm run db:migrate:dev            # sales tables, roles and policies, step-06-dev branch
npm run db:connector:dev          # gives the connector role a password, written to .env
npm run dev
node scripts/local-token.mjs you@example.com "a long test password"   # prints a token and the company id
npm run db:seed:dev -- <companyId>
npm test
```

`npm run hyperdrive:create` makes the Hyperdrive config for the live branch. It creates a random password, gives it to Neon and Cloudflare, and prints only the config's ID.

## Checks

- `npm run typecheck`: clean.
- `npm test`: 86 tests pass, several runs in a row, against a real Neon branch that is wiped and migrated before each run.
- Twenty calls at the same time from two companies: no rows crossed over.
- If saving an order line fails, the order itself is undone too.
- MCP Inspector CLI: `tools/list --strict` has no errors or warnings. The three new tools also worked when called from it.

## Known limits

- Neon's owner role can itself skip row-level security, so `FORCE` doesn't hold it back. That is why the Worker never signs in as the owner.
- Order numbers come from one counter shared by all companies. No data leaks, but a jump from #1256 to #1300 hints that other companies are busy.
- If the connection drops exactly while an order is being saved, the server can't tell whether it was saved. It says so and asks the model to look with `list_orders` first, instead of sending the order again.
- `create_order` can't add a new customer or change an order.

## Connected clients

Tested on 17 December 2026 with the step 04 and step 05 connectors switched off. Both apps signed in with the same account. The tool calls come from the Worker's logs, not from what the apps said.

| Question | Tool called | Claude | ChatGPT |
| --- | --- | --- | --- |
| November 2026 orders, 5 at a time | `list_orders` | 23 orders, PKR 447,150, #1255 to #1251 | Same |
| Show me the next page | `list_orders` with the cursor | #1250 to #1246 | Same |
| Sales by month, June to November | `get_sales_summary` | 124 orders, PKR 2,278,500 | Same |
| Record a new order | `create_order` | #1257 for Fresh Basket, PKR 10,850 | #1256 for Kausar Cash and Carry, PKR 17,300 |

- **Claude:** 5 tool calls. Screenshots `claude.png` (paging), `claude-2.png` (totals, and the question before saving), `claude-3.png` (order saved).
- **ChatGPT:** 8 tool calls. Screenshots `chatgpt.png` and `chatgpt-2.png` (paging), `chatgpt-3.png` (totals), `chatgpt-4.png` and `chatgpt-5.png` (order).
- Both orders are in the live database with the right lines and prices.

**Both apps asked before saving,** as the tool's description tells them to. I typed "Fresh Baskit" on purpose. Claude read it as Fresh Basket and said so in its question, before anything was saved.

**The first try saved nothing.** I moved on before the orders were saved. In Claude I hadn't answered its question yet. In ChatGPT I had confirmed, but it stopped without calling the tool. The logs showed no `create_order` call and the database had no new order, so it was safe to confirm again. ChatGPT also looked with `list_orders` before trying again, so there is only one order.

### How I know the calls went through Hyperdrive

- The deployed Worker's settings list one database connection, the Hyperdrive config. It has no Neon address or password, so there is no other way to reach the sales data.
- The password of `sales_connector` on the live branch was made by a script and given only to Hyperdrive.
- To see it in the dashboard: **Hyperdrive**, `learn-mcp-step-06`, **Metrics** shows the number of queries.

## Practice

Practice: 1 B, 2 C, 3 C, 4 D, 5 B, 6 D, 7 D, 8 A, 9 B, 10 C, 11 A, 12 D, 13 D, 14 B, 15 A

## Reflection

- What I learned: one lock is not enough to keep companies apart. Each query asks only for its own company, and the database checks again with row-level security. When I removed the filter from one query, every answer still looked right, so I also need a test for each lock on its own.
- What was hard and how I got past it: my new orders didn't appear in either app and I thought the server was broken. The logs showed that `create_order` had never been called, because the orders were still waiting to be confirmed. I confirmed them and checked that each one was saved only once.
- What I will learn next on my own: how to serve many companies from one server, with a separate database for a large customer (book chapter 19), before step 07.
