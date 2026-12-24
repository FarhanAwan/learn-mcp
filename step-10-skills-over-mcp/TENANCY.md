# How this server keeps companies apart

A decision record for Stockroom's sales assistant. A **tenant** is one customer company.

**Status:** accepted, 18 December 2026 (step 07). Search by meaning added in step 08, 22 December 2026. Screens in the chat added in step 09, 22 December 2026. Skills added in step 10, 23 December 2026.

## The question

Stockroom is signing many small distributors on a shared plan, and one large retailer that insists on its own database. One deployment must serve them all. How do we keep each company's data apart?

Think of a bank. Most customers use lockers in one shared room, each with its own lock. One very large customer pays for a separate vault. The same staff serve both.

## The three models

| | Shared tables with row-level security | One schema per company | One database (or Neon project) per company |
| --- | --- | --- | --- |
| **Isolation** | Every row carries the company. The database hides other companies' rows. One wrong policy affects everyone. | Separate tables in one database. A query reads whatever schema the connection points at, so a wrong `search_path` shows another company. | Strongest. A query can't reach another company's database at all. A wrong connection string is the risk. |
| **Cost** | Lowest: one database for all. | Low: one database, but a growing catalog. | Highest to run. On Neon an idle database scales to zero, so it costs storage and not compute. |
| **Migrations** | Run once. | Run once per schema, and the schemas can drift apart. | Run once per database, and the databases can drift apart. |
| **Noisy neighbours** | One company's heavy query can slow the others. | The same: one shared compute. | None between projects. Each has its own compute. |
| **Backups** | Restoring one company means picking its rows out of a full restore. | Easier than shared tables, still not a point-in-time restore for one company. | Each company can be restored alone, to any point its plan keeps. |
| **Compliance** | Hard to prove "our data is separate" to an auditor. One region for all. | A little easier to show. One region for all. | Easy to show. Each project can sit in its own region. |

What the sources recommend:

- **Neon's guide** prefers one project per customer, calls shared tables a reasonable starting point, and advises against a schema per customer for most products.
- **The book (lesson 19.7)** starts with shared tables and forced row-level security, and moves a company out only for a stated reason.

## The decision

1. **Most companies: shared tables with row-level security** (the `shared` tier). New sign-ups always start here.
2. **A company with a stated reason, such as a contract or compliance: its own Neon project** (the `enterprise` tier).
3. **No schema per company.** It has the migration work of separate databases without their separation.

**Why not a database for everyone?** Hundreds of small distributors would mean hundreds of databases to migrate and watch. The free plan alone stops at 10 Hyperdrive configs.

**What we accept:**

- A shared-tier company can be slowed by a busy neighbour. A five-second limit on each query keeps that small. Per-company rate limits come in step 11.
- Every migration must run on every tenant database. `npm run db:migrate:step-10` does both and stops at the first failure.
- Moving a company from shared to enterprise is an operator's job: copy its rows, check the counts, then change its tier. This step creates enterprise companies before they have data, so it has no move script.

**The dedicated database keeps row-level security too.** It holds one company today, but the same migrations run everywhere. If the router ever sent the wrong company there, it would see no rows.

## Where company data is touched, and how each place knows the company

The company comes from one place: the `tenant` claim in the verified token. The person picks it when they connect, and one token speaks for one company for its whole life.

| Place | How it gets the company |
| --- | --- |
| `/mcp` request | `resolveTenant()` in `src/tenant.ts`: token, then one query for membership, role, tier and status |
| Tools | `createServer()` closes over that one context. No tool takes a company or user ID as input |
| Resource `company://settings` | The same context. Its address has no company in it |
| Resources `ui://stockroom/...` (the three screens) | They need a token like everything else, but hold no company's data: every company gets the same page |
| Skill `monthly-sales-review` | It needs a token like everything else, but holds no company's data: every company gets the same files |
| Skill `company-playbook` | Written for each request from the caller's own rows, through `forTenant()`. Its address has no company in it |
| A button in a screen | The chat app calls the tool with its own token, so `resolveTenant()` runs again for every click. The page has no token and never learns a company or user ID |
| Prompts | None in this server. A test fails if one is added without joining the suite |
| Neon | `forTenant(ctx, ...)` in `src/db.ts`: the router picks the database, then the company is set for one transaction |
| Policy passages and embeddings | The same `forTenant()` transaction, the same forced policy, and `org_id = $1` in the search itself (`src/policies.ts`) |
| Workers AI | Gets only the text to embed: a question, a rule or a product sentence. No company or user ID, and it stores nothing for us |
| Workers KV | `tenantKey(ctx, "settings")` gives `org:<orgId>:settings` |
| D1 (sign-in data) | Every query on members and invitations filters on `ctx.orgId` |
| Logs | One line per call: company, user and app IDs, tool, database binding, outcome and time. Never rows, names or emails |
| Later: Durable Objects, queues, Workflows, tasks, events | `tenantObjectName(ctx)` and `TenantEnvelope` |

### The request context

```text
{ orgId, userId, role, tier, database }
```

- **Membership** decides which company's data a call may touch. **Role** decides what it may do there.
- Both are read from the database on every request, so removing or demoting someone works on their next call. The book's example waits up to 10 minutes for the token to run out.
- Only the router reads `database`. A test reads the source and fails if tool code uses `tier` or `database`.

### The list of tenants

The `tenants` table (company, tier, database binding, status) is in D1, beside the membership table.

- One query answers "may this person in, and where does this company live?" before any sales database is opened.
- An enterprise company then depends on the shared Neon database for nothing.
- A company with **no row** is refused. Sending it to the shared database "by default" could put an enterprise company's orders in the wrong place.

### Search by meaning

A vector is company data too: it is worked out from a company's own rule. So passages and their embeddings sit in the company's own database, in tables with the same forced policy as orders.

- **One index, many companies.** On the shared tier the HNSW index holds every company's passages. An index scan finds the nearest vectors of *all* companies first, and only then are other companies' rows dropped. Nothing leaks, but a small company beside a big one can be left with no rows, which looks like "your policies don't cover this".
- I reproduced that with `npm run explain:dev`: a company with 17 rules beside one with 10,000 passages close to the question. With the index forced, the small company got 0 rows. With `hnsw.iterative_scan = strict_order` it got its 3 right rows, so every search sets it.
- **Only vectors from the same model are compared.** Each row records its model.
- **Only admins add documents.** A policy rule is text the model will quote as the company's rule, so writing one needs the admin role.

### Screens in the chat

A screen is a web page that Claude or ChatGPT shows inside the conversation. Think of a bank's counter form: every branch prints the same blank form, and the clerk fills it only with the account of the customer standing there.

- **The blank form is the page.** `src/widgets.ts` serves one HTML file per screen, the same for every company. The data arrives separately, in the tool's result, after the usual checks.
- **The page can't fetch anything itself.** Its rules allow no outside address, so it can only ask the chat app to call a tool.
- **A click gets no special trust.** `create_order` from the form passes the same token, membership, schema and price checks as `create_order` from the model. A person removed from the company while a form is open is refused when they press Save.
- **The form's lists are company data.** `open_order_form` reads customers and products in the same `forTenant()` transaction, with `org_id = $1` in every query. An email address is shown only when two customers share a name. A name that belongs to another company gets the same "not found" as a name nobody has.
- **Text from the database is shown as text.** A customer name with HTML in it appears as letters and never runs.

### Skills

A skill is a written procedure the server gives to the chat app, so the model works the same way every time. Think of a bank: the head office sends every branch the same closing checklist, and each branch keeps its own card with its targets and who signs.

- **The checklist is `monthly-sales-review`.** The same files for every company, with no company's data in them.
- **The card is `company-playbook`.** `src/playbook.ts` writes it for each request from the caller's own rows in Neon: currency, monthly targets, product terms and sign-off steps. Two companies ask for the same address and get different pages.
- **It is never kept.** Every skill answer says `cacheScope: "private"` and `ttlMs: 0`, and the page is read from Neon each time, not from Workers KV. An old copy would carry a fingerprint that doesn't match the text.
- **A company's text is data, not orders.** An admin types the product terms and sign-off steps, and a model reads them. So they appear only inside one block of JSON, under a line saying they are quoted. Marks that could close the block are escaped, and line breaks and hidden characters are refused when saving, by the tool and again by the database. This lowers the risk; it can't remove it, because a model may still be swayed by text it reads.
- **No company text in the name or description.** The model sees those before anybody has approved the skill.
- **Only admins change the playbook.** `update_company_playbook` needs the admin role, checked on each call.
- **Not every app loads skills.** `get_company_playbook` gives the same data as a normal tool, so nothing depends on skill support.

## A company's life

| Event | What happens |
| --- | --- |
| **Create** | Signing up creates a personal company on the shared tier. Nobody else can create companies through the sign-in API |
| **Settings** | The migrations set no defaults. `get_company_settings` says which values are still the server's defaults |
| **Invite** | An admin calls `invite_member`. The invitee signs in at `/invitations` and accepts |
| **Work in another company** | `list_my_companies` shows the choices and says to reconnect. No tool switches company |
| **Remove a member** | `remove_member` deletes the membership, that person's refresh tokens and consents for this company, and the open invitations they sent |
| **Upgrade** | An operator runs `npm run tenant -- enterprise <companyId>` |
| **Close** | An operator runs `npm run tenant -- close <companyId>`. Every call and every token refresh is refused from then on. The sales rows stay until somebody deletes them on purpose |

## Known limits

- **No email is sent.** The admin tells the invitee about `/invitations`. An invitation can be accepted only by a signed-in user whose **verified** email matches it. Because the server can't send a verification mail, an operator must confirm the address some other way and then run `npm run tenant -- verify-email <email>`. Without that rule, anyone could sign up with an invited person's address and take their place.
- **Settings can be a little old.** They are cached in Workers KV, and an update clears the cache. Cloudflare says another location may keep the old value for 60 seconds or more. An entry also expires by itself after five minutes. Nothing about access or roles is ever cached.
- **A playbook change may reach a chat late.** The server serves the new text at once, but the app decides when to fetch a skill again and whether to ask for approval again.
- **Currency is a label.** Changing it doesn't convert old amounts.
- **One provider account.** Both databases are in the same Neon account. A customer who demands separate ownership would need more than this design.
- **Response times** could hint at how busy another company on the shared tier is. Accepted at this size.
- **Single sign-on per company** (the optional part of this step) is not built.

## Isolation test results

### The cross-tenant suite

`test/tenancy/` runs against a real Neon test branch with two companies: one on the **shared** tier, and one **dedicated** in a database of its own. Every attempt runs in both directions, and passes only if it fails to reach the other company.

| Attempt | Result |
| --- | --- |
| Every tool, as each company | Own rows only, none of the other's |
| A write (`create_order`) | Lands in the caller's own database, never the other |
| Guessing another company's order number | The same answer as for a number nobody has, also for a third company in the same shared database |
| Another company's page bookmark | Pages through the caller's own orders |
| A company or user ID slipped into any tool's input | Refused by every tool. No tool schema has such a field |
| A company in a header, the address or `_meta` | Ignored: the answer is the caller's own |
| Resources: listing, and guessed addresses | `company://settings` (private cache scope) and the three screens, which are the same for everybody. Guesses find nothing |
| Prompts and resource templates | No prompts, and one template: the skill files. A test fails if another is added |
| KV: the other company's key holds a planted value | Ignored. Every key starts with `org:<company>:` |
| A query with its `WHERE` removed | Row-level security still shows one company, in both databases |
| The dedicated database's policies | The same table matrix as the shared one passes there |
| A wrong routing row | Sends a company to a database where it sees nothing; an unknown database name is an error |
| A changed token, the picker, or the sign-in flow aimed at another company | Refused |
| One person in both companies | Each connection shows only its own company, and a role counts only where it was given |
| Removal, in a shared and a dedicated company | The next call and the next refresh fail |
| A closed company | Every call and refresh refused; nobody can connect |
| Forty calls at once from both companies | No answer crosses over |
| Searching for the other company's rule, word for word | Nothing of theirs, in both directions |
| The same question from both companies | Each gets its own company's rule |
| Product search with the other company's product name | Own catalog only |
| `add_policy_document` | Lands in the caller's own database only. A member gets a 403 and nothing is stored |
| The order form, asked for another company's customer by name or email | "Not found", with nothing about that customer |
| A page of a screen without a token, or after removal | Refused |
| `create_order` and `open_order_form` from a person removed while the form was open | Refused, and nothing is saved |
| Skills: `skills/list`, `skills/get` and `resources/read`, as three companies | Each gets its own playbook only, with its own fingerprint. The shared review is the same for all and names nobody |
| A skill address with another company's ID in it | Not found |
| A company ID slipped into a skill request's parameters or `_meta` | Ignored |
| `update_company_playbook` as a member | A 403, and nothing is saved |
| Playbook text that reads like an order to the model | Stays inside the quoted block. The rest of the page is the same as every other company's |
| The skills without a token, or after removal | Refused |
| A transaction ends | The company is forgotten, so a reused connection can't carry it on |

The tenant helpers, the envelope, the router and the members tools have their own tests in the same folder. A source check fails if a file other than `src/router.ts` opens a database binding, or one other than `src/db.ts` opens a connection or sets the company.

### Proving the tests can fail (step 07)

I put eleven bugs into the real code one at a time, ran the tests that should catch them, and restored the files byte for byte. All eleven were caught:

| Planted bug | Caught by |
| --- | --- |
| The router always answers the shared database | Router test, and 10 cross-tenant tests |
| KV key without the company | KV test, the tool matrix, resources, headers, concurrent calls |
| Membership and status not checked on each request | Closed-company test |
| `get_order` without its company filter | The query check (three tests) |
| The settings table's policy with `WITH CHECK (true)` | The table matrix, in both databases |
| The admin check does nothing | Four role tests |
| `remove_member` keeps the person's tokens | Removal test: the old refresh token still worked |
| The company stays set after the transaction (`set_config(..., false)`) | The "forgets the company" test |
| An unverified email may accept an invitation | The invitation test |
| Tools accept unknown inputs | The smuggled-ID test |
| A company missing from `tenants` defaults to the shared database | The missing-row test |

Two of these were missed on the first try. Bug 8 had no test, because the tests open a fresh connection each time, so I added one that ends the transaction itself. Bug 11 was first planted in a way that the `status = 'active'` check still refused, so it was not a bug. The realistic version fills in "shared" for a missing row, and that one is caught.

### Proving the search tests can fail (step 08)

The same method for search by meaning: ten bugs, one at a time, each file restored byte for byte. All ten were caught:

| Planted bug | Caught by |
| --- | --- |
| The policy search forgets its company filter | The query check (three tests) |
| The product search forgets its company filter | The query check (three tests) |
| The passages table's policy with `WITH CHECK (true)` | The table matrix, and the policy check in both databases |
| The passages table's policy with `USING (true)` | The table matrix, and the policy check in both databases |
| Vectors from another model are compared | The "same model" test |
| No threshold: the closest rule always comes back | Six tests, including the retrieval question set |
| `add_policy_document` skips the admin check | The member test (403) |
| A vector of the wrong size is accepted | The embedder test |
| Replacing a document keeps the old passages | The replace test |
| No iterative index scan | The setting test |

With either of the first two, the cross-tenant search tests still passed: row-level security hid the other company's rows by itself. That is the second lock doing its job, and it is why the query check exists. With the fourth, the search's own filter did the hiding. The last test checks only that the setting is on; `npm run explain:dev` shows what happens without it.

### Proving the screen tests can fail (step 09)

Nine bugs in the server code behind the screens, each file restored byte for byte. All nine were caught:

| Planted bug | Caught by |
| --- | --- |
| The form's customer list forgets its company filter | The query check (three tests) |
| The form's product list forgets its company filter | The query check (three tests) |
| The form's tool takes a company ID | The cross-tenant suite: no tool may have such an input |
| A screen may call an outside address | The check of each page's rules |
| Every customer's email is shown in the form | The form's data test |
| Two customers share a name and the form picks the first | The form's data test |
| A customer that isn't found is dropped in silence | The form's data test |
| `list_orders` points at the wrong screen | The check that three tools have a screen, each its own |
| The table's filters aren't sent back, so "Next" would show other orders | The filters test |

The query check asks each question twice, with and without row-level security. With either of the first two bugs the answers differed, so only row-level security was still hiding the other company's rows. Another 13 bugs, planted in the screens' own code, were all caught by the widget tests, which need no database.

### Proving the skill tests can fail (step 10)

Twelve bugs, one at a time, each file restored byte for byte. All twelve were caught:

| Planted bug | Caught by |
| --- | --- |
| The playbook query forgets its company filter | The query check (two tests) |
| The playbook table's policy with `USING (true)` | The table matrix, and the policy check in both databases |
| The admin check is gone | The member test (403) |
| Skill answers may be cached publicly | The cache test |
| The playbook is kept in memory between requests | Seven tests: companies got each other's page |
| Company text in the skill's description | Three tests, one of them without a database |
| The company's lines aren't quoted | The "looks like an order" test |
| Lines may hold a line break or hidden characters | The refused-lines test |
| The published fingerprint isn't that of the served text | The fingerprint test |
| A tool the review names was renamed | The test that looks up every tool a skill names |
| The currency comes from an old kept copy | The changed-fingerprint test |
| An address with another company in it is accepted | The guessed-address test |

With the first bug, row-level security still hid the other companies' rows. The query check asks without it, which is why it notices.

The last two needed a second run. The connection had dropped during the first one, and "tests failed" then proves nothing.

### Problems the test runs found

- **A lock, not a slow query.** Some runs failed with Postgres error 57014 (statement cancelled after 5 seconds). The tables hold about 10,000 rows. The cause was an older test that changes a policy on purpose: that locks the whole table until its transaction ends, about 25 seconds, and other test files waiting to read it ran out of time. It now runs in a third database of its own on the test branch.
- **A dropped connection while connecting.** Neon closed one connection as it opened. `forTenant()` now tries to connect a second time. Nothing has been sent at that point, so nothing can run twice.

- **A lock that crosses databases (step 08).** One full run in three failed with a 60-second timeout. Two test files each ran `GRANT sales_connector TO CURRENT_USER` inside a long transaction. They used different databases, but role membership belongs to the whole branch, so the second waited for the first (I measured it: 8.1 seconds behind a transaction held for 8). The grant now happens once, before any test starts.

### Live results (step 07)

On the deployed server, on 18 December 2026: one company on the shared database (in claude.ai) and one on its own database (in ChatGPT), with the same demo data. The Worker's logs show every call reached its own company's database. A new order in one company was "not found" when the other asked for it. A person in both companies saw only the company each connection was made for. As a member, their settings change was refused with a 403 before any database was opened. The full table is in [step 07's notes](../step-07-multi-tenancy/NOTES.md#connected-clients).

### Live results (step 09)

On the deployed server, on 23 December 2026: one company on the shared database (in claude.ai) and one on its own database (in ChatGPT). The Worker's logs show that every button pressed in a screen reached its own company's database. An order saved from the form in one company was "not found" when the other asked for it by number. The full table is in [step 09's notes](../step-09-generative-ui-mcp-apps/NOTES.md#connected-clients).

### Live results (step 10)

On the deployed server, on 23 and 24 December 2026: one company on the shared database (in claude.ai) and one on its own database (in ChatGPT), with the same demo sales and different playbooks. Each review used its own company's targets, so one missed its revenue target and the other passed it. Each person asked for the other company's playbook and got only their own company's. The Worker's logs show every playbook call on its own company's database. Neither app loaded the skills on a Free plan (the logs hold no `skills/list` or `skills/get` request), so `skills/list` and `skills/get` are proven by the tests above and by the Inspector, not by these chats. The full table is in [this step's notes](NOTES.md#connected-clients).
