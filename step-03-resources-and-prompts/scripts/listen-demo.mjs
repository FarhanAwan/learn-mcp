// Watch a list-changed notice arrive, with two requests against `npm run dev`:
// 1. hold a subscriptions/listen stream open (asking for resource list changes),
// 2. create a note in a second request while it is open,
// then print every message the stream delivered.
//
// Run it in a second terminal while `npm run dev` is running:
//   node scripts/listen-demo.mjs                       (default http://127.0.0.1:8787/mcp)
//   node scripts/listen-demo.mjs https://<your-worker>.workers.dev/mcp
// Note: on the deployed Worker the two requests may reach different copies of
// the Worker, and the notice only reaches a stream on the same copy (see NOTES.md).

const url = process.argv[2] ?? "http://127.0.0.1:8787/mcp";
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "listen-demo", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const headers = (method, name) => ({
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  "MCP-Protocol-Version": "2026-07-28",
  "Mcp-Method": method,
  ...(name ? { "Mcp-Name": name } : {}),
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1. Open the listen stream and print what arrives.
const stop = new AbortController();
const listen = await fetch(url, {
  method: "POST",
  headers: headers("subscriptions/listen"),
  signal: stop.signal,
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "subscriptions/listen",
    params: { notifications: { resourcesListChanged: true }, _meta: META },
  }),
});
console.log(`listen: HTTP ${listen.status}, ${listen.headers.get("content-type")}`);
const reader = listen.body.pipeThrough(new TextDecoderStream()).getReader();
const reading = (async () => {
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    for (const line of value.split("\n")) {
      if (line.startsWith("data:")) console.log(`  stream <- ${JSON.parse(line.slice(5)).method}`);
    }
  }
})().catch(() => {});

// 2. Create a note in a second request.
await wait(1000);
const created = await fetch(url, {
  method: "POST",
  headers: headers("tools/call", "create_note"),
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "create_note", arguments: { title: "Listen demo", body: "Created while a listen stream was open." }, _meta: META },
  }),
});
const reply = await created.json();
console.log(`create_note: ${reply.result?.content?.[0]?.text ?? JSON.stringify(reply.error)}`);

// Give the notice a moment to arrive, then close the stream.
await wait(2000);
stop.abort();
await reading;
