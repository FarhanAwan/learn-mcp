import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every 2026-07-28 request describes itself: protocol version, client and
// capabilities travel in _meta, so the server needs no session.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// Send one JSON-RPC request to /mcp through the Worker's own fetch handler.
async function rpc(id: number, method: string, params: Record<string, unknown>, name?: string) {
  const headers: Record<string, string> = {
    // A real client always sends Host; an in-process fetch does not, and the
    // handler refuses requests without one (DNS-rebinding protection).
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (name) headers["Mcp-Name"] = name;
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    id: number;
    result?: {
      tools?: { name: string }[];
      content?: { type: string; text: string }[];
      structuredContent?: Record<string, string>;
      isError?: boolean;
    };
    error?: unknown;
  };
}

function callTool(id: number, name: string, args: Record<string, unknown>) {
  return rpc(id, "tools/call", { name, arguments: args }, name);
}

describe("learn-mcp-step-02", () => {
  it("lists exactly the two tools", async () => {
    const reply = await rpc(1, "tools/list", {});
    const names = reply.result?.tools?.map((tool) => tool.name).sort();
    expect(names).toEqual(["get_time", "greet"]);
  });

  it("keeps no state between 20 concurrent greet calls", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person-${i + 1}`);
    // Fire all 20 calls at once, so any shared state would show up as a mix-up.
    const replies = await Promise.all(names.map((name, i) => callTool(100 + i, "greet", { name })));

    replies.forEach((reply, i) => {
      expect(reply.id).toBe(100 + i);
      expect(reply.error).toBeUndefined();
      const greeting = reply.result?.structuredContent?.greeting ?? "";
      // Each reply carries its own name, and no other caller's name.
      expect(greeting).toContain(`${names[i]}!`);
      for (const other of names) {
        if (other !== names[i]) expect(greeting).not.toContain(`${other}!`);
      }
    });
  });

  it("returns the time in a requested time zone", async () => {
    const reply = await callTool(2, "get_time", { timezone: "Asia/Karachi" });
    expect(reply.result?.structuredContent?.timezone).toBe("Asia/Karachi");
    expect(reply.result?.isError).toBeFalsy();
  });

  it("defaults to UTC when no time zone is given", async () => {
    const reply = await callTool(3, "get_time", {});
    expect(reply.result?.structuredContent?.timezone).toBe("UTC");
  });

  it("returns a clear, recoverable error for an unknown time zone", async () => {
    const reply = await callTool(4, "get_time", { timezone: "Mars/Base" });
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content?.[0]?.text).toContain("not a valid IANA time zone");
  });
});
