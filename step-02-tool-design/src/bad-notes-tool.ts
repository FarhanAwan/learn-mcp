import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// ⚠️ A deliberately BAD tool, kept only for the comparison in TOOL-DESIGN.md.
// It is never registered on the live server (src/index.ts doesn't import it).
// Every choice below is a mistake on purpose; the good tools fix each one.
export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    // Vague name: no verb and no user words, so a client that searches tool
    // names for "save" or "delete" may never find it.
    "notes",
    {
      // No description: the model has to guess what the tool does and when.
      inputSchema: z.object({
        // Free text for the action: "add", "save", "remove", "del"... all
        // reach the handler, and only some of them work.
        op: z.string(),
        // Loose on purpose: any value at all, no limits (the bad version's whole point).
        data: z.any(),
      }),
      // No annotations: the host can't tell a read from a delete, so it can't
      // ask the user before a delete. No output schema either.
    },
    async ({ op, data }) => {
      // One tool doing four jobs, with the store's raw key layout leaking out.
      if (op === "add") {
        const key = String(Date.now());
        await env.NOTES.put(key, JSON.stringify(data));
        return { content: [{ type: "text", text: "ok" }] };
      }
      if (op === "del") {
        await env.NOTES.delete(String(data));
        return { content: [{ type: "text", text: "ok" }] }; // "ok" even if nothing was there
      }
      if (op === "get") {
        const value = await env.NOTES.get(String(data));
        // Raw JSON or the word "null": the model can't tell "missing" from "empty".
        return { content: [{ type: "text", text: String(value) }] };
      }
      // An opaque failure the model can't recover from.
      throw new Error("ERR_OP");
    },
  );
}
