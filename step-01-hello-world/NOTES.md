# Step 01: Hello World

**Live MCP URL:** https://learn-mcp-step-01.farhankhanawan.workers.dev/mcp

## What I built

A small remote MCP server on Cloudflare Workers (Worker `learn-mcp-step-01`), with no sign-in yet. It has two read-only tools:

- `greet`: takes a `name` and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time; UTC if left out. An unknown time zone returns a clear error the model can retry from.

The server is stateless. Cloudflare's `createMcpHandler` is created once when the Worker starts, and for every request it calls a factory that builds a new `McpServer` and registers the tools. Nothing about a request is kept in memory between calls. It answers 2026-07-28 requests (protocol version and capabilities in `_meta`, `server/discover`) and also older clients that still send `initialize`.

## Run, test and deploy

```bash
npm install
npm run typecheck   # wrangler types && tsc (TypeScript 7, type-check only)
npm test            # Vitest in the Workers runtime
npm run dev         # local server at http://127.0.0.1:8787/mcp
npm run deploy      # wrangler deploy
```

Built with Wrangler (`wrangler.jsonc`), because my fork was taken before the bootcamp moved to the Cloudflare CLI (`cf`). Step 02 converts its copy with `cf migrate`.

Local check: MCP Inspector (`npx @modelcontextprotocol/inspector`), transport Streamable HTTP, URL `http://127.0.0.1:8787/mcp`. Listed both tools, called `greet` with "Ayesha" and `get_time` with `Asia/Karachi`.

## Tests

5 tests pass, including 20 concurrent `greet` calls with different names, each reply carrying only its own name.

What would break with one `McpServer` at module level: I tried it. With plain `greet` nothing showed, because the tool keeps no data. When a tool kept the caller's name on the server for a moment, the shared server failed 4 of 5 tests (the concurrent calls returned HTTP 500), while the per-request factory passed all 5. The factory keeps each request's data apart.

## Connected clients

- Claude (claude.ai, custom connector, no sign-in): asked it to greet Farhan; it called `greet` and replied "Hello, Farhan! Welcome to the learn-mcp server." Screenshot: `claude.png`.
- ChatGPT (custom MCP server as a plugin, no authentication): picked the plugin with `@` and asked it to greet Farhan; it called `greet` and got the same reply. Screenshot: `chatgpt.png`.

## Reflection

- What I learned: an MCP server is an ordinary web endpoint; the handler can live for the whole Worker, but the server and anything holding request data must be new for every request.
- What was hard and how I got past it: the first deploy failed because my Cloudflare account had no workers.dev subdomain yet; I checked it in the dashboard and deployed again. The tests also got 403 until the test requests sent a `Host` header like a real client.
- What I will learn next on my own: how the model chooses between tools from their names and descriptions (book 17.2), before step 02.
