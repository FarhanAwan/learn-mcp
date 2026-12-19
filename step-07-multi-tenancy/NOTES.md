# Step 07: Multi-tenant architecture

**Live MCP URL:** https://learn-mcp-step-07.farhankhanawan.workers.dev/mcp

Route: FDE Hackathon

Hours: total 6

## What I built

The step 06 server, copied as a new Worker (`learn-mcp-step-07`), now serves many companies from one deployment. Most companies share one database. One company can have a database of its own. The tools don't know which kind they are using.

Think of a bank. Most customers rent a locker in one shared room, each with its own lock. One large customer pays for a separate vault. The same staff serve both, and a clerk never decides which room to open: the bank's records do.

- **Own resources.** A new D1 sign-in database, a new KV namespace for settings, a new secret, two new Hyperdrive configs (caching off), and Neon branches `step-07` (live, shared), a separate project for the dedicated company, and `step-07-dev` and `step-07-test` for local work and tests. Nothing from step 06 is shared or changed.
- **One tenant context per request** (`src/tenant.ts`): company, person, role, tier and database, worked out once from the verified token and one database query. Membership and role are read again on every request.
- **The tenant router** (`src/router.ts`) is the only code that turns a company into a database. A test reads the source and fails if a tool reads the tier or names a database.
- **Migrations run on every tenant database.** `npm run db:migrate:step-07` checks both databases first, then applies the same files to each.
- **Tenant-scoped names.** `tenantKey()` gives `org:<company>:settings` for KV; `tenantObjectName()` and `TenantEnvelope` are ready for Durable Objects and background work in later steps.

The design, the comparison of the three isolation models and the limits are in [TENANCY.md](TENANCY.md).

### New tools and resource

| Tool | Who | What it does |
| --- | --- | --- |
| `get_order` | everyone | One order by its number. Another company's order gets exactly the same answer as a number nobody has. |
| `list_my_companies` | everyone | My companies and my role in each. Says to reconnect to switch: no tool can switch company. |
| `get_company_settings` | everyone | Currency, the month the financial year starts, and the large-order amount. |
| `update_company_settings` | admin | Changes one or more of them. Anyone else gets `Forbidden (403)`. |
| `invite_member` | admin | Invites an email address as member or admin. No email is sent; the person accepts at `/invitations`. |
| `remove_member` | admin | Removes a person. Their access stops on their next call, in every app. |
| resource `company://settings` | everyone | The same settings, private to the caller. The address has no company in it. |

The settings change real answers: amounts are labelled with the company's currency, `list_orders` and `get_order` flag an order worth more than the large-order amount, and the sales tools accept the period `this_fiscal_year`.

## Which check catches which bug

The cross-tenant suite in `test/tenancy/` tries every way I could think of to reach the other company, in both directions, with one company on the shared database and one on its own. The list is in [TENANCY.md](TENANCY.md#isolation-test-results).

To prove the tests can fail, I put eleven bugs into the real code one at a time and restored the files byte for byte afterwards. All eleven were caught. Two of them taught me something:

- **"The company stays set after the transaction" was missed at first.** The tests open a new connection every time, so a left-over company never reaches anyone there. In production, Hyperdrive lends the same connection to one company after another. I added a test that ends the transaction itself and checks that the company is gone.
- **My first "missing tenants row" bug was not a bug.** The `status = 'active'` check still refused the company. The realistic mistake fills in "shared" when the row is missing, quietly putting a big customer's data in the shared database. That one is caught.

The test runs also found two real problems: an older test held a table lock long enough to make other tests time out, and Neon dropped one connection while it was being opened. Both are explained in TENANCY.md and fixed.

## How to run it

The connection strings go in git-ignored files: see `.dev.vars.example`.

```bash
npm install
npm run auth:migrate:local        # sign-in tables and the tenants table, local D1
npm run db:migrate:dev            # both local databases (shared and "enterprise")
npm run db:connector:dev          # the connector role's local password, written to .env
npm run dev
node scripts/local-token.mjs you@example.com "a long test password"   # prints a token and the company id
npm run tenant:dev -- seed <companyId>
npm test
```

Operator commands (`npm run tenant -- ...` for the live server): `where`, `enterprise`, `seed` and `close` take a company id; `verify-email` takes an address. `npm run hyperdrive:create -- --dry-run` shows the Hyperdrive plan without changing anything.

## Checks

- `npm run typecheck`: clean.
- `npm test`: 144 tests pass, five runs in a row, against a Neon test branch that is wiped and migrated before each run. `test/tenancy/` uses one shared and one dedicated company.
- The step 06 data matrix and query check still pass, and cover the new tools and the settings table.
- Eleven planted bugs, all caught (above).
- MCP Inspector CLI: `tools/list --strict` shows 13 tools, no errors or warnings.
- The work-checker skill: its report is in `step-check.md`.

## Known limits

See [TENANCY.md](TENANCY.md#known-limits).

## Connected clients

Tested on 18 December 2026, with the step 04, 05 and 06 connectors switched off. Two people, two accounts, two apps:

- **Ali**, admin of "AliCompany company", in **claude.ai**. That company uses the shared database.
- **Bilal**, admin of "bilal company", in **ChatGPT**. I gave that company its own database (`npm run tenant -- enterprise`) before it had any data. Both companies then got the same 255 demo orders.

The tool calls and the database each one reached come from the Worker's own log lines, not from what the apps said.

| What I did | App, person, company | Tool called (log) | Database (log) | Result |
| --- | --- | --- | --- | --- |
| Which company am I connected to, and its settings? | Claude, Ali, AliCompany | `list_my_companies`, `get_company_settings` | shared | AliCompany, admin, PKR |
| Record an order for Fresh Basket | Claude, Ali, AliCompany | `create_order` | shared | Order #1258 |
| Change my company's currency to USD | ChatGPT, Bilal, bilal company | `update_company_settings` | dedicated | Saved |
| Show my 3 latest orders | ChatGPT, Bilal, bilal company | `list_orders` | dedicated | In USD, no #1258 |
| Show me order #1258 | ChatGPT, Bilal, bilal company | `get_order` | dedicated | Refused: "not found in your company" |
| Invite Bilal as a member | Claude, Ali, AliCompany | `invite_member` | none | Invited. Bilal accepted at `/invitations` |
| Reconnect, pick AliCompany, latest orders | ChatGPT, Bilal, AliCompany | `list_my_companies`, `list_orders` | shared | Member; #1258 in PKR |
| Change the currency to USD | ChatGPT, Bilal, AliCompany | `update_company_settings` | none | Refused: "Forbidden (403)" |
| Reconnect, pick bilal company | ChatGPT, Bilal, bilal company | `get_company_settings` | dedicated | Admin, USD |

Afterwards, the databases agreed: order #1258 is only in the shared database, the USD setting is only in the dedicated one, and AliCompany still has no saved settings.

- **Claude:** `claude.png` (company, settings, latest orders), `claude-2.png` (order #1258).
- **ChatGPT:** `chatgpt.png` (currency changed), `chatgpt-2.png` (own orders in USD), `chatgpt-3.png` (Ali's order refused), `chatgpt-41.png` and `chatgpt-42.png` (inside AliCompany as a member), `chatgpt-5.png` (back in bilal company), `chatgpt-6.png` (the server's 403).

**The first refusal wasn't the server's.** When Bilal, a member, first asked to change AliCompany's currency, ChatGPT said no by itself, because it had seen "Member" earlier. The log had no `update_company_settings` call at all, so that proved nothing about the server. I asked ChatGPT to call the tool anyway. The log then showed the call refused as `forbidden`, with no database opened. A polite model is not a security check: the server has to refuse on its own.

**One operator step.** No email is sent, so before Bilal could accept the invitation I marked his address as verified with `npm run tenant -- verify-email`. Both accounts are mine.

## Practice

Practice: 1 B, 2 C, 3 D, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C, 11 A, 12 B, 13 D, 14 A, 15 D

## Reflection

- What I learned: one server can keep companies in different databases without any tool knowing which one it uses. The company comes only from the token, and membership and role are checked again on every call. I also learned that a model saying no is not security: ChatGPT first refused a member's settings change by itself, but the log showed the server was never called, so I had to make it call the tool to see the server's own 403.
- What was hard and how I got past it: the tests failed now and then with timeouts, and I first thought the database was too slow. The real cause was an older test that changes a policy on purpose and locks the whole table for about 25 seconds. Moving that test to its own database fixed it, and five runs in a row passed.
- What I will learn next on my own: re-read book lessons 19.7 and 18.12, where I missed practice questions (when a big customer needs its own database, and why data must never live in the Worker's memory), then read how search by meaning works with pgvector before step 08.
