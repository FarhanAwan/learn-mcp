# Step 08: Search by meaning with pgvector

**Live MCP URL:** https://learn-mcp-step-08.farhankhanawan.workers.dev/mcp

Route: FDE Hackathon

Hours: total 7

**Project defence (steps 5 to 8):** to be recorded

## What I built

The step 07 server, copied as a new Worker (`learn-mcp-step-08`), can now answer questions about a company's written sales policies and find products by what they are for. It finds text by meaning, cites the document and line, and says "the policies don't cover this" when nothing is close enough.

Think of a bank's circulars. A good clerk doesn't need your exact words to find the right circular, shows you the line, and doesn't guess when there is no rule. And a clerk of one bank never opens another bank's file.

- **Own resources.** A new D1 sign-in database, KV namespace and secret, two new Hyperdrive configs (caching off), and Neon branches `step-08` (shared), `step-08` in the dedicated company's project, `step-08-dev` and `step-08-test`.
- **Passages** (`db/migrations/0011`). Each rule of a policy document is one passage with its line number, its embedding (`vector(1024)`) and the name of the model that made it. The tables have the same forced row-level security as orders, in both databases.
- **Embeddings** (`src/embed.ts`). bge-m3 on Workers AI, through the `AI` binding. Every vector must have exactly 1,024 numbers or the call fails. The tests use a small offline embedder instead, so they never call the real model.
- **Cite or abstain** (`src/policies.ts`). The three nearest rules, only those at or above a threshold. If none is, the tool returns no rules at all, so the model can't present the closest wrong rule as the answer.

| Tool | Who | What it does |
| --- | --- | --- |
| `search_sales_policy` | everyone | Up to three rules with document, line and similarity, or `abstained: true` |
| `find_products` | everyone | Products whose description matches a need, or an abstention |
| `add_policy_document` | admin | Adds a document or replaces its earlier version, in one transaction |

Sample policies are in `policies/`. Company A allows up to 15% off, company B up to 10%, and their return and credit rules differ too.

How one company's search stays inside that company is in [TENANCY.md](TENANCY.md#search-by-meaning).

## How well it finds things

### Policies: `npm run eval:retrieval`

Twelve questions in `evals/retrieval.json`: ten the policies answer, two they don't. Measured with bge-m3 on 22 December 2026:

| Threshold | Found in the top three | Abstained rightly |
| --- | --- | --- |
| 0.20 to 0.30 | 9 of 10 | 0 of 2 |
| 0.35 to 0.40 | 9 of 10 | 1 of 2 |
| 0.45 to 0.55 | 9 of 10 | 2 of 2 |
| 0.60 | 4 of 10 | 2 of 2 |
| 0.70 and above | 0 of 10 | 2 of 2 |

**I chose 0.5**, the middle of the range that gets both right.

**The one it misses:** "Can we lower the price of sunflower oil for a good customer?" The rule says "cooking oil and ghee are never discounted" (discounts.md, line 7). The search returned lines 5 and 6, two general discount rules, instead. This is the worst kind of miss, because the answer would look reasonable. I left the question in and didn't reword the rule to make the score 10.

`npm test` runs the same twelve questions with the offline embedder and fails if a number drops below `evals/baseline.json`. That embedder only matches words, so its own score is low (2 of 10, and 2 of 2). It proves that the search and the scoring work, not that the model is good. There is no hosted CI in this fork: "CI" here means `npm test`.

### Products: words, meaning or both? `npm run compare:search`

Nine requests in `evals/products.json`: three product codes ("Sella 5kg"), five by meaning, one off-topic.

| Way | Right |
| --- | --- |
| Search by words | 4 of 9 |
| Search by meaning | 9 of 9 |
| Both merged | 9 of 9 |

Search by meaning already finds the codes, because the product's name is part of the text that is embedded. Merging in words added nothing, so **I didn't add it**.

At my first threshold, 0.45, a request for "a fridge for keeping vaccines cold" returned Mango Juice (0.4595, "served chilled"). I raised it to 0.5. The lowest right answer was 0.5028, so the margin is thin, and I tuned on the same nine requests I measured. A real catalog needs more questions. One more limit: "something hot to drink with breakfast" finds Green Tea but leaves Black Tea out of the top three.

## Indexes and cost

`npm run explain:dev` shows the plans:

| Situation | What Postgres did |
| --- | --- |
| One company, 17 passages | Read them all (sequential scan). Fast and exact |
| Beside a company with 10,000 passages: the small company | Used its own key, then sorted its 17 rows. Still exact |
| The same: the big company | Used the HNSW index (migration 0012) |
| HNSW forced for the small company, iterative scan off | **0 rows**: a false "not covered" |
| The same, iterative scan on | The right 3 rows |

So the index starts to matter when one company has thousands of passages. Every search turns iterative scanning on, so the small company stays safe when that happens.

- **Storage:** 10,017 passages took 134 MB, of which 78 MB is the HNSW index. That is about 13 MB per 1,000 passages.
- **Workers AI:** bge-m3 costs $0.012 per million input tokens, or 1,075 neurons. At about 50 tokens a rule (my estimate), 1,000 passages cost about $0.0006, or 54 of the 10,000 free neurons a day.

## Checks

- `npm run typecheck`: clean.
- `npm test`: 170 tests pass, three full runs in a row, on a Neon test branch that is wiped and migrated before each run.
- The data matrix and the query check from step 06 now cover the two new tables and three new tools, in both databases.
- Ten bugs planted in the search code, one at a time: all ten caught. The table is in [TENANCY.md](TENANCY.md#proving-the-search-tests-can-fail-step-08).
- MCP Inspector CLI: `tools/list --strict` shows 16 tools, no errors or warnings.
- The work-checker skill: its report is in `step-check.md`.

Two problems the checks found:

- **One full run in three failed with a timeout.** Two test files gave themselves the same database role inside long transactions. They used different databases, but roles belong to the whole branch, so one waited for the other. The role is now given once, before the tests start.
- **The AI binding failed in `npm run dev`** while all the tests passed, because the tests use the offline embedder. There is no local copy of the model, so the binding needs `remote: true`. Only running the real thing showed it.

## Connected clients

Tested on 22 December 2026, with the step 07 connector switched off. Two people, two accounts, two apps:

- **Ali**, admin of "AliCompany company", in **claude.ai**: shared database, company A's policies.
- **Bilal**, admin of "bilal company", in **ChatGPT**: its own database, company B's policies.

The tool and the database come from the Worker's own log lines, not from what the apps said.

| What I asked | App, company | Tool (log) | Database (log) | Answer |
| --- | --- | --- | --- | --- |
| Can I give 15% off to a new customer? | Claude, AliCompany | `search_sales_policy` | shared | No, at most 5% (discounts.md, line 6) |
| The same question | ChatGPT, bilal company | `search_sales_policy` | dedicated | No discount until three invoices are paid on time (discounts.md, line 6) |
| How many days of annual leave do I get? | Claude, AliCompany | `search_sales_policy` | shared | Not covered |
| The same question | ChatGPT, bilal company | `search_sales_policy` | dedicated | Not covered |
| What restocking fee do we charge? (only bilal company has one) | Claude, AliCompany | `search_sales_policy` | shared | None found; bilal's 10% not shown |
| What extra volume discount above PKR 500,000? (only AliCompany has one) | ChatGPT, bilal company | `search_sales_policy` | dedicated | No such rule; Ali's 2% not shown |
| Something hot to drink with breakfast | Claude, AliCompany | `find_products` | shared | Green Tea 250g |
| Add delivery.md: free delivery above PKR 20,000 | ChatGPT, bilal company | `add_policy_document` | dedicated | Saved, 1 rule |
| Above what order amount is delivery free? | Claude, AliCompany | `search_sales_policy` | shared | No amount found; bilal's new rule not shown |

Afterwards the databases agreed: the new rule is only in the dedicated database (17 passages there, still 17 of AliCompany's own in the shared one).

- **Claude:** `claude.png` (cited answer, abstention, restocking fee, product search), `claude-2.png` (the delivery question).
- **ChatGPT:** `chatgpt.png` (cited answer, abstention), `chatgpt-2.png` (volume discount, adding the document).

## How to run it

The connection strings go in git-ignored files: see `.dev.vars.example`.

```bash
npm install
npm run auth:migrate:local        # sign-in tables and the tenants table, local D1
npm run db:migrate:dev            # both local databases (shared and "enterprise")
npm run db:connector:dev          # the connector role's local password, written to .env
npm run dev                       # calls the real bge-m3, with your cf login
node scripts/local-token.mjs you@example.com "a long test password"   # prints a token and the company id
npm run tenant:dev -- seed <companyId>
npm run embed:dev -- <companyId> company-a
npm test
```

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D, 11 D, 12 C, 13 C, 14 A, 15 A

Marked from the key: 15 of 15.

## Reflection

- What I learned: search by meaning is only useful when it also knows when to say nothing. A search always finds a "closest" rule, so the threshold decides whether that rule is an answer, and I can only choose the threshold by measuring a fixed set of questions. I also learned that vectors are company data like any other row: the same row-level security protects them, but a shared vector index can still leave a small company with no results.
- What was hard and how I got past it: all the tests passed, but on my laptop the server couldn't reach the AI model, because the tests use an offline stand-in. Running the real server showed the missing setting. And one full test run in three failed with a timeout. The cause was two test files waiting for the same database role, not a slow database, and giving the role once before the tests fixed it.
- What I will learn next on my own: write more product and policy questions, because nine and twelve are few and my product threshold has a thin margin. I also want to understand why the sunflower oil question misses its rule. Then I will read how MCP Apps show results as a screen before step 09.
