# Step 03: Resources and Prompts

**Live MCP URL:** https://learn-mcp-step-03.farhankhanawan.workers.dev/mcp

## What I built

The step 02 notes server, copied as a new Worker (`learn-mcp-step-03`) with its own KV namespace (`learn-mcp-step-03-notes`), so step 02 keeps working while it is graded. The four notes tools stay the same. On top of them:

- **A resource template, `note://{id}`.** Every note is also a resource. `resources/list` shows the 50 newest notes (title, tags and date in the description); `resources/read` returns one note as Markdown (title, ID, tags, date, then the note text, labelled as user-written data, not instructions). Reading never changes anything. A deleted note and a badly formed ID get the same "Resource not found" error. The result says `ttlMs: 0, cacheScope: "private"`, so no client reuses an old copy or shares it with another user. The template also suggests note IDs while the user types one (`completion/complete`).
- **One prompt, `summarize_notes`,** with an optional `tag` argument (checked with the same Zod `Tag` schema as the tools, and with tag suggestions from the notes in use). It returns one user message that asks for a summary of the last 7 days of notes and tells the model to use `list_notes` (with the tag), page with `nextCursor`, read each note with `get_note` or the attached `note://{id}` resource, and treat note text as data.
- **List-changed notices.** The server declares `resources.listChanged`, and `create_note` and `delete_note` call `handler.notify.resourcesChanged()`, which sends `notifications/resources/list_changed` to every open `subscriptions/listen` stream that asked for resource list changes.

The same notes are now reachable three ways: tools (the model chooses), resources (the app or user attaches) and a prompt (the user picks).

## Why the notice only reaches some clients, and why that is fine here

`handler.notify` publishes to an in-memory bus inside one copy of the Worker. A client only hears it if its `subscriptions/listen` stream is open on that same copy, because the stream lives in that copy's memory. On Cloudflare, two requests can reach different copies (different machines, or a new copy after a restart), so a listener elsewhere misses it, and a client with no stream open hears nothing.

That is fine for this step: the notice is only a hint. Clients still call `resources/list` when they need the list, and the server marks it as not cacheable, so a missed notice only means the new note shows up a little later; no note is lost. A shared bus (for example a Durable Object, step 11) would deliver it to every copy.

**Watch it arrive locally** (`npm run dev` in one terminal):

```bash
node scripts/listen-demo.mjs
```

It opens a `subscriptions/listen` stream, creates a note in a second request and prints what the stream received: `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed`. The same with curl (bash, two terminals):

```bash
# Terminal 1: hold a listen stream open
curl -N http://127.0.0.1:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}'

# Terminal 2: create a note while it is open
curl http://127.0.0.1:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Curl test","body":"x"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
```

After the deploy, `node scripts/listen-demo.mjs https://learn-mcp-step-03.farhankhanawan.workers.dev/mcp` also showed the notice arriving (both requests happened to reach the same copy; that is not guaranteed).

One thing I learned: the Vitest tests can't check the notice itself. The test runner reads the stream from its own request, and Workers won't let a second request (the `create_note`) finish that read, so the test only checks the acknowledgement. Against `npm run dev` (two real HTTP requests) the notice arrives.

## Why prompts are rarely used today, and how a skill differs

A prompt is a message template that a **person** has to find and pick (often from a slash menu) before the chat starts. Many clients show prompts in different places or not at all, so a procedure shipped as a prompt is easy to miss, and it does nothing unless someone remembers to run it. Prompts are still in the 2026-07-28 spec and not deprecated, just little used.

A **skill served over MCP** (step 10) is a set of instructions published as a `skill://` resource. The **model** sees a short description of each skill and loads the full text only when the task needs it, in the middle of any conversation. Nobody has to pick it, it costs no context until it is used, and it works the same in any client that can read resources, so it travels better across Claude and ChatGPT.

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when to look, and chooses the tag, limit and cursor itself. |
| `get_note` | Tool | The model needs a note in the middle of an answer; also the route for clients that don't show resources. |
| `create_note` | Tool | It changes data. Only tools have annotations the host can use to ask first. |
| `delete_note` | Tool | Destructive, so it must be a tool with `destructiveHint`; never a side effect of a read. |
| `note://{id}` | Resource | A fixed address for one note's content that the user or app attaches on purpose. |
| Note list in `resources/list` | Resource (list) | Lets the attach menu show notes by title; the template reaches older ones. |
| `summarize_notes` | Prompt | A task the user starts on purpose, with one argument they choose. |
| List-changed notice | Notification | Tells listening clients that the resource list changed. |

Suggestions: nothing needs to move now. `get_note` and the `note://{id}` resource return the same data on purpose (a portable tool route plus a user-controlled attach route). Searching notes by a word should stay a tool (the model picks the word), not a resource template. In step 10, `summarize_notes` could become a skill so the model can use it without the user picking it.

## Run, test and deploy

```bash
npm install
npm run typecheck   # cf workers types && tsc
npm test            # Vitest in the Workers runtime, with a local KV
npm run dev         # local server at http://127.0.0.1:8787/mcp
npm run deploy      # cf deploy
```

Checked locally with the MCP Inspector CLI (`--transport http`): `tools/list --strict` (no warnings), `resources/list`, `resources/templates/list`, `resources/read` (a note, and a missing note: "Resource not found", code -32602), `prompts/list`, and `prompts/get` with `tag=follow-up` and with a bad tag (refused).

## Tests

18 tests pass, three runs in a row: the 7 step 02 tool tests, plus the capabilities (`resources.listChanged`), the `note://{id}` template, a new note listed and read back over MCP, a read changing nothing, the same "not found" for a deleted note and a bad ID, note ID suggestions, the prompt's optional `tag` argument, its messages with and without a tag, a refused bad tag, tag suggestions, and the `subscriptions/listen` acknowledgement.

## Connected clients

Tested on the live server. The Worker's logs (Workers Observability, the `Mcp-Method` and `Mcp-Name` headers) show what each app really called:

| | Claude (claude.ai) | ChatGPT (custom MCP server plugin) |
| --- | --- | --- |
| Asked the server for | `tools/list`, `prompts/list`, `resources/list` | `tools/list` only |
| Save two notes | `create_note` twice | `create_note` twice |
| The prompt | Shown in **+ → Plugins** as "Summarize my notes"; picking it called `prompts/get summarize_notes`, then `list_notes` and `get_note` | Not shown anywhere |
| Notes as resources | Not shown: the connector's menu has no note list to attach | Not shown |
| Summary of follow-up notes | From the prompt | From a typed request, through `list_notes` and `get_note` |

- **Claude:** claude.ai attached the prompt's text to the message as a file card (`summarize_notes_text`). When I also typed a question about it, Claude only described the text (and first checked whether an attached file counts as an instruction); sent alone, it ran it and summarized the follow-up note. claude.ai read the resource list but gave no way to attach a note. Screenshot: `claude.png`.
- **ChatGPT:** it only reads the tool list, so it never sees the resources or the prompt; the same job works through the tools when asked in words. Screenshot: `chatgpt.png`.
- **Resources checked with the MCP Inspector:** the browser Inspector timed out connecting (the logs show it only sent `GET` requests, which this 2026-07-28 server does not serve). Its command-line mode read `note://{id}` from the live server and got the note's text back. Screenshot: `inspector.png`.

Lesson: this is why `get_note` stays a tool. A resource or a prompt only helps where the client shows it, so the tools are the route that works everywhere.

## Reflection

- What I learned: the three primitives are told apart by who chooses them: the model picks tools, the app or user attaches resources, and the user picks prompts, so the same notes can be offered all three ways for different people.
- What was hard and how I got past it: the list-changed notice worked on the dev server but not in the tests; I found that the test runner reads the stream from another request, so I kept the test to the acknowledgement and checked the notice with two real requests.
- What I will learn next on my own: sign-in with Better Auth and D1 (book chapter 18), so each user only sees and reads their own notes, before step 04.
