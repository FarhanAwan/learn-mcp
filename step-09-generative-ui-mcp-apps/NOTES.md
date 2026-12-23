# Step 09: Screens in the chat with MCP Apps

**Live MCP URL:** https://learn-mcp-step-09.farhankhanawan.workers.dev/mcp

Route: FDE Hackathon

Hours: total 8

**Project defence:** not needed for this step. The next one is step 10.

## What I built

The step 08 server, copied as a new Worker (`learn-mcp-step-09`), can now show its answers as screens inside the chat. Nobody asks for a screen by name. The user asks a question, and the model picks the tool whose screen fits it.

Think of a bank counter. The clerk doesn't read a whole ledger aloud. They pick the right printed form, fill it in for the customer standing there, and hand it over.

| Question | Tool | Screen |
| --- | --- | --- |
| "Show me our latest orders" | `list_orders` | A table, with order lines on request and buttons for the next and previous page |
| "How did our sales change month by month?" | `get_sales_summary` | A chart, with buttons for month, product and customer, and the numbers in a table |
| "New order for Fresh Basket: 3 Saffron 1g" | `open_order_form` (new) | A form, already filled in with what the user said. Its Save button calls `create_order` |

- **Own resources.** A new D1 sign-in database, KV namespace and secret, two new Hyperdrive configs (caching off), and Neon branches `step-09` (shared), `step-09` in the dedicated company's project, `step-09-dev` and `step-09-test`.
- **One file per screen.** `npm run build:widgets` turns each React page (`widgets/src/`) into one HTML file of about 480 KB with everything inside. The build fails if a page needs anything from outside. It runs before every deploy.
- **Standard APIs only.** `@modelcontextprotocol/ext-apps`, nothing made for one client.
- **Text still works.** Every tool also returns its answer in words and as structured data, so an app without screens loses only the picture.
- **Fixed screens.** The model chooses between three screens and never writes HTML itself. Free screens are hard to keep safe.
- **The model picks by description.** Each description says which question the tool answers, which screen it shows, and when to use another tool.
- **Saving needs two clicks.** The form shows the order and its total first, then saves. If the connection drops while saving, the form says the order may already be saved and asks the user to check first.

How the screens stay inside one company is in [TENANCY.md](TENANCY.md#screens-in-the-chat).

## How I checked it

| Check | Result |
| --- | --- |
| Type check, server and screens | Clean |
| Full server tests on a real Neon branch | 186 of 186, three runs in a row |
| Screen tests (no database) | 25 of 25 |
| Planted bugs | 22 of 22 caught: 9 in the server, 13 in the screens |
| MCP Inspector, `tools/list --strict` | Clean, 17 tools, three with a screen |
| All three screens with the real local server, in a locked frame with no network | Worked, and one Save made one order |

**What went wrong on the way**

- The first full run failed 3 of 186. All three were mistakes in the tests. One had accepted a customer's name even when the server was only repeating it under "not found", so I made that test stricter.
- Dark mode passed its tests and still didn't work in a real browser, because the build tool had rewritten the colours. Now the build checks for it.
- Over a mobile hotspot the connection kept dropping, and some planted-bug runs "failed" for that reason only. I didn't count them and repeated them on a steady connection.

## Connected clients

Tested on 23 December 2026, with the step 08 connector switched off. Two people, two accounts, two apps:

- **Ali**, admin of "AliCompany company", in **claude.ai**: shared database.
- **Bilal**, admin of "bilal company", in **ChatGPT**: its own database.

The tool and the database come from the Worker's own log lines, not from what the apps said.

| What I did | App, company | Tool (log) | Database (log) | Result |
| --- | --- | --- | --- | --- |
| Asked for the latest orders | Claude, AliCompany | `list_orders` | shared | Table, 1 to 20 of 255 |
| The same question | ChatGPT, bilal company | `list_orders` | dedicated | Table, ten per page |
| Pressed Next | both | `list_orders` | each its own | The next orders |
| Asked how sales changed by month | both | `get_sales_summary` | each its own | Chart by month |
| Pressed another button in the chart | both | `get_sales_summary` | each its own | The chart changed |
| New order: 3 Saffron 1g for Fresh Basket | Claude, AliCompany | `open_order_form`, then `create_order` | shared | Order #1259 saved, PKR 3,600 |
| New order: 5 Black Tea 900g for Al-Madina Store | ChatGPT, bilal company | `open_order_form`, then `create_order` | dedicated | Order #1256 saved, PKR 7,250 |
| "Show me order 1259" (it is AliCompany's) | ChatGPT, bilal company | `get_order` | dedicated | "Does not exist in your company's records" |

Afterwards the databases agreed: #1259 is only in the shared database, #1256 only in the dedicated one, and each was saved once.

### Test checklist

| Area | Claude (web) | ChatGPT (web) | Local test host |
| --- | --- | --- | --- |
| Rendering: table, chart, form | Yes | Yes | Yes, also at 375 px wide |
| Theming: light | Yes | Yes | Yes |
| Theming: dark | Yes | Yes | Yes |
| Buttons that call a tool: Next, chart buttons, Save | Yes | Yes | Yes |
| Error states: refused call, lost connection, empty list, missing field | Not tried live | Not tried live | Yes |

Claude Desktop was not tried.

### What differs between the two

- **Choosing the connector.** For the first question, Claude asked me to pick the connector ("Continue, using Stockroom step 09"). ChatGPT used it straight away.
- **Rows per page.** Claude left the page size at the tool's default of 20. ChatGPT's table had ten rows per page. Next kept the size in both.
- **The frame.** Claude shows the connector's and the tool's name above the screen. ChatGPT shows the tool's title ("Opened Show orders in a table") and a button to enlarge it.
- **Text around the screen.** ChatGPT repeats more of the data in words and adds cards of its own.
- **Memory.** ChatGPT mentioned a "Kausar Cash and Carry order dated 17 December". Neither company has an order with that date here. It is probably from my chat in step 06, where I saved a test order for that customer. An app's own memory can put old data next to a correct screen, and the server can't prevent that.
- **The same in both.** After Save, the model's earlier sentence ("nothing is saved yet") stays in the chat beside the saved order. The form tells the model about the save, and in ChatGPT the next answer knew about it.

### Screenshots

- **Claude:** `claude.png` (table), `claude-2.png` (chart), `claude-3.png` (after Next), `claude-4.png` (form), `claude-5.png` (order saved).
- **ChatGPT:** `chatgpt.png` (table, after Next), `chatgpt-2.png` (chart by product), `chatgpt-3.png` (order saved, and AliCompany's order not found).

## How to run it

The connection strings go in git-ignored files: see `.dev.vars.example`.

```bash
npm install
npm run auth:migrate:local        # sign-in tables and the tenants table, local D1
npm run db:migrate:dev            # both local databases (shared and "enterprise")
npm run db:connector:dev          # the connector role's local password, written to .env
npm run dev                       # builds the screens, then starts the server
npm run widgets:host              # the screens alone, with sample data: http://localhost:8790
npm test                          # the screens first, then the server
```

After changing a screen, reconnect the connector in the app: the apps keep a copy of the page.

## Practice

Practice: 1 A, 2 B, 3 C, 4 D, 5 A, 6 B, 7 D, 8 C, 9 B, 10 C, 11 D, 12 A, 13 D, 14 C, 15 A

Marked from the key: 15 of 15.

## Reflection

- What I learned: a screen in the chat is only the front counter. The page is the same for every company and holds no data. The real work is still done by the tool behind it, and every click goes through the same checks as a question typed in the chat. I also learned that the model chooses the screen from the tool's description, so that text is part of the design.
- What was hard and how I got past it: a passed test isn't always the full story. Dark mode passed its tests but failed in a real browser, so I looked at the real page and added a check to the build. Later the internet kept dropping, and some tests failed only because of that. I learned to read why a test failed before believing it, and ran them again on a steady connection.
- What I will learn next on my own: how MCP Apps behave in Claude Desktop and on a phone, because I tested only the web apps. I also want to understand why ChatGPT brought an old order from its memory into a new answer. Then I will read about skills over MCP before step 10.
