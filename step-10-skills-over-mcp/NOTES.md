# Step 10: Skills over MCP

**Live MCP URL:** https://learn-mcp-step-10.farhankhanawan.workers.dev/mcp

Route: FDE Hackathon

Hours: total 8

**Project defence (steps 9 and 10):** to be recorded

## What I built

The step 09 server, copied as a new Worker (`learn-mcp-step-10`), now also hands the AI app two **skills**: written procedures the model loads only when it needs them.

Think of a bank. Head office sends every branch the same month-end checklist. Each branch also has its own card, with its targets and who signs. The checklist is the same everywhere. The card never leaves its branch.

| Skill | Who gets it | What is in it |
| --- | --- | --- |
| `monthly-sales-review` | Every company, the same files | Which tools to call and in what order, one chart and one table, then a short written review from a template |
| `company-playbook` | Built for the company that asks | Its currency, monthly targets, product terms and sign-off steps, from its own rows in Neon |

- **Two new tools, 19 in all.** `update_company_playbook` lets an admin change the playbook; a member gets a 403. `get_company_playbook` gives the same data as a normal tool, because not every app loads skills.
- **One new table.** `sales.company_playbook`, with the same forced row-level security as the others.
- **Own resources.** A new D1 sign-in database, KV namespace and secret, two new Hyperdrive configs (caching off), and new Neon branches. My first Neon project had reached 10 branches, so the shared database of this step is in a second free project.

## My decisions

- **The SDK does the protocol work, I decide who sees what.** `@modelcontextprotocol/server/ext/skills` answers `skills/list` and `skills/get`, serves the files through `resources/read` and works out each file's fingerprint. I decide which skills a caller gets, and how long an answer may be kept.
- **Never kept, never shared.** Every skill answer is `private` with a lifetime of 0, and the playbook is read from Neon each time, not from the settings cache. An old copy would carry a fingerprint that doesn't match its text.
- **The fingerprint is the version.** The extension has no version field. When an admin changes a target, the text changes, so the fingerprint changes, and the app can see that this is new content to approve. The shared skill also has a `version` in its own header, for people.
- **What an admin types is data.** It appears only inside one quoted block, under a line saying so. Characters that could close the block are escaped. Line breaks and hidden characters are refused, by the tool and again by the database. This lowers the risk of a planted instruction but can't remove it, so every tool still checks the company and the role itself.
- **No company text in a skill's name or description.** The model sees those before anybody has approved the skill.

More on how the skills stay inside one company is in [TENANCY.md](TENANCY.md#skills).

### Tool descriptions or skill?

I read all 19 descriptions beside the skill. Nothing had to move:

| Text | Where it stays | Why |
| --- | --- | --- |
| The order of the review: trend, products and customers, orders, targets, summary | Skill | It covers several tools. No single tool's description should hold it |
| "One chart and one table, not a chart for every number" | Skill | It is about the whole review |
| "Get their yes" before `create_order` or a settings change | Tool description | It must hold on every call, also in an app without skills |
| "Only a company admin may do this" | Tool description, and checked on the server | The same |
| "Use `list_orders` for the orders themselves" | Tool description | It helps the model choose one tool |

## How I checked it

| Check | Result |
| --- | --- |
| Type check, server and screens | Clean |
| Full server tests on a real Neon branch | 211 of 211, three runs in a row |
| Screen tests (no database) | 25 of 25 |
| Planted bugs | 12 of 12 caught |
| MCP Inspector, `tools/list --strict` | Clean, 19 tools |
| MCP Inspector, `skills/list`, `skills/get`, `resources/read` on the local server | Both skills, three files |

**What went wrong on the way**

- The first full run failed on two of my older tests. They still expected 17 tools and 12 migrations.
- The script that gives a company its own database didn't know about the playbook. A company that had saved only a playbook could have been moved without it. The script now refuses.
- The internet dropped while two of the planted bugs were running. The runs said "tests failed", but only because no database could be reached. I didn't count them and ran both again.
- The first ChatGPT sign-in didn't finish. The server's log shows my "Allow", but ChatGPT never came back for its access token. The second try worked. I don't know the cause for certain.

## Which apps support skills

Checked on 23 December 2026:

- **[Official matrix](https://modelcontextprotocol.io/extensions/client-matrix):** nothing is marked for Claude (web, Desktop and Code), and ChatGPT is marked "Partial".
- **[Claude's own docs](https://claude.com/docs/connectors/building/skills):** chats can load a connector's skills on paid plans. My plan is Free, which isn't in that list.
- **MCP Inspector:** the matrix marks nothing, but its command line did list and open both skills for me.
- **ChatGPT, tried live on a Free plan:** no skill from this server. It named one skill, its own "Plugin Management", and called ours "available Stockroom tools, not separately registered skills" ([screenshot](chatgpt-skills.png)). Its review didn't follow the skill either: no comparison with October, and much longer than the template. The fallback works: it read the targets with `get_company_playbook`.
- **Claude, tried live on a Free plan:** no skill either. It searched its skill catalog, found nothing from Stockroom, and read the targets and sign-off steps "with the playbook tool instead" ([screenshot](claude-skills.png)).

## Connected clients

Tested on 23 and 24 December 2026, with the step 09 connector switched off. Two people, two accounts, two apps:

| | Bilal in ChatGPT | Ali in Claude |
| --- | --- | --- |
| Company and database | bilal company, its own database | AliCompany, the shared database |
| Playbook | Revenue 400,000, orders 25. A preview, a confirmation in the chat, then ChatGPT's own permission question ([screenshot](chatgpt-save-permission.png)) | Revenue 500,000, orders 20. A preview that said "Nothing is saved yet", then my "yes" ([screenshot](claude-playbook-preview.png)) |
| Review of November 2026 | Revenue 447,150, above target. Orders 23, below target ([targets](chatgpt.png), [chart](chatgpt-chart.png)) | Revenue 447,150, below target. Orders 23, above target ([review](claude.png), [orders table](claude-orders.png)) |
| Asked for the other company's playbook | Not available. It got only bilal company's own ([screenshot](chatgpt-other-company.png)) | Refused: "This connection is for AliCompany" ([screenshot](claude-other-company.png)) |

Both companies have the same demo sales. The verdicts are opposite because each review used its own company's playbook.

In Claude the first answer stopped after the orders table. I had to ask once more before it wrote the review.

The Worker's logs show every call from ChatGPT on bilal company's own database, and every call from Claude on the shared one. The server also writes a line for every skill request. There is none since the deploy: neither app asked for `skills/list` or `skills/get`.

## How to run it

The connection strings go in git-ignored files: see `.dev.vars.example`.

```bash
npm install
npm run auth:migrate:local        # sign-in tables and the tenants table, local D1
npm run db:migrate:dev            # both local databases (shared and "enterprise")
npm run db:connector:dev          # the connector role's local password, written to .env
npm run dev                       # builds the screens, then starts the server
npm test                          # the screens first, then the server
```

## Practice

Practice: 1 B, 2 C, 3 D, 4 B, 5 C, 6 A, 7 D, 8 B, 9 C, 10 A, 11 C, 12 A, 13 A, 14 D, 15 D

Marked from the key: 15 of 15.

## Reflection

- What I learned: a skill is a written procedure, and a tool does the work. The checklist can be the same for every company, but the targets must come from the company's own rows. The same sales were a good month for one company and a missed target for the other. I also learned that what an admin types is data, never an instruction to the model.
- What was hard and how I got past it: both chat apps ignored the skills on my Free plans, although the tests and the Inspector showed that they work. The normal tool for the playbook gave the same targets, so the review still worked. Testing with two people in one browser was also easy to get wrong: Claude's sign-in page still showed Bilal, and I had to switch to Ali before I allowed it.
- What I will learn next on my own: how a skill behaves in an app that really loads it, with the approval question and a changed fingerprint. Then I will read about Durable Objects before step 11, because a draft order needs one place that remembers it.
