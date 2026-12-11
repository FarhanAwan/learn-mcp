# Step 02: Designing Good Tools

**Live MCP URL:** https://learn-mcp-step-02.farhankhanawan.workers.dev/mcp

## What I built

The step 01 server, turned into a notes server (Worker `learn-mcp-step-02`, no sign-in yet). The notes are kept in a Workers KV namespace bound as `NOTES` (`learn-mcp-step-02-notes`), never in the Worker's memory, because any copy of the Worker may answer the next call.

Four tools:

- `list_notes` (read-only): newest notes first, as short summaries (ID, title, tags, date) without the note text. Optional `tag` filter, `limit` 1 to 50 (default 20) and a `cursor` for the next page.
- `get_note` (read-only): one note in full. The note text is labelled as user-written data, not instructions.
- `create_note`: saves a note with a title (up to 120 characters), a body (up to 5,000) and up to 5 lower-case tags.
- `delete_note` (destructive, idempotent): deletes one note by ID.

Every tool has a Zod 4 input and output schema, returns structured content plus a short text summary, and has annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). A missing note or a bad argument returns an error the model can act on, for example "No note has the ID … Call list_notes to see the current notes and their IDs."

`src/bad-notes-tool.ts` is a deliberately bad version (one tool called `notes`, no description, free-text `op`, `data` of any type, no annotations). It is not registered on the server. `TOOL-DESIGN.md` compares it with the four tools.

## Moving to the Cloudflare CLI

Step 01 used Wrangler. I committed a plain copy first, then ran `cf migrate`, which wrote `cloudflare.config.ts`. The scripts now use `cf` (`cf dev`, `cf deploy`, `cf workers types && tsc`), the tests read `cloudflare.config.ts` (`config: true`), and `wrangler.jsonc` is gone. `cf` still builds this project with the Wrangler bundler, because `cf migrate` sets it up that way.

## Run, test and deploy

```bash
npm install
npm run typecheck   # cf workers types && tsc
npm test            # Vitest in the Workers runtime, with a local KV
npm run dev         # local server at http://127.0.0.1:8787/mcp
npm run deploy      # cf deploy
```

Local check with the MCP Inspector (Streamable HTTP, `http://127.0.0.1:8787/mcp`): it listed the four tools, created and listed a note, and showed the clear errors for a missing note and an empty title. Its strict schema check found one portability warning (`nextCursor` typed as string-or-null), so `nextCursor` is now simply left out on the last page.

## Tests

7 tests pass, three runs in a row: the four tools and their annotations, a full create / read / list / delete round trip, errors for a missing note, refused bad input (empty or long title, bad tag, too many tags, bad ID, limit 500), tag filtering, newest-first paging with a cursor, and 20 concurrent creates that each keep their own note.

## Connected clients

I sent five prompts that don't name any tool: save a note about a call with Karachi Foods tagged follow-up, list my notes, show the full note, list notes tagged follow-up, delete the note. The Worker's logs (Workers Observability, the `Mcp-Name` header) show which tool each app called:

| Prompt | Claude | ChatGPT |
| --- | --- | --- |
| Save a note | `create_note` | `create_note` |
| What notes do I have? | `list_notes` | `list_notes` |
| Show the full note | `get_note` | `get_note` |
| Which notes are tagged follow-up? | `list_notes` (with the tag) | `list_notes` (with the tag) |
| Delete the note | `delete_note` | `delete_note` |

- Claude (claude.ai, custom connector, no sign-in): picked the right tool every time. Screenshot: `claude.png`.
- ChatGPT (custom MCP server as a plugin, no authentication): also picked the right tool every time, but it looked at first as if it hadn't. For "what notes do I have" its card showed the note text, although `list_notes` returns no text: ChatGPT filled it in from earlier in the chat. For the delete it first showed its own "Confirm deletion" button (the `destructiveHint` at work) and called `delete_note` only after I confirmed. Screenshots: `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`.

Lesson: a client's chat view is not proof of which tool ran; the server's logs are.

## Reflection

- What I learned: the model chooses a tool only from its name, description and schema, so those are the real interface; and data that must last between calls belongs in a shared store like KV, not in memory.
- What was hard and how I got past it: moving from Wrangler to `cf` in the middle of the step; I committed the plain copy first so `cf migrate` could run, then fixed the config, scripts and tests one by one.
- What I will learn next on my own: resources and prompts, the other two MCP primitives (book chapter 17), before step 03.
