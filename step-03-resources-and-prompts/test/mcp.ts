import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// Every 2026-07-28 request describes itself: protocol version, client and
// capabilities travel in _meta, so the server needs no session.
export const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

export type ToolResult = {
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
export type Reply = {
  id: number;
  result?: ToolResult & { tools?: { name: string; annotations?: Record<string, boolean> }[] } & Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
};

let nextId = 1;

// Send one JSON-RPC request to /mcp through the Worker's own fetch handler.
export async function rpc(method: string, params: Record<string, unknown>, name?: string): Promise<Reply> {
  const worker = exports.default;
  if (!worker) throw new Error("The Worker has no default export.");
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
  const id = nextId++;
  const response = await worker.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
  });
  expect(response.status).toBe(200);
  const reply = (await response.json()) as Reply;
  expect(reply.id).toBe(id);
  return reply;
}

export async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const reply = await rpc("tools/call", { name, arguments: args }, name);
  expect(reply.error).toBeUndefined();
  return reply.result as ToolResult;
}

export const text = (result: ToolResult) => result.content?.map((c) => c.text).join("\n") ?? "";

/** Create a note through the create_note tool and return the saved note. */
export async function create(title: string, tags: string[] = [], body = `Body of ${title}`) {
  const result = await call("create_note", { title, body, tags });
  expect(result.isError).toBeFalsy();
  return result.structuredContent as { id: string; title: string; tags: string[]; body: string };
}
