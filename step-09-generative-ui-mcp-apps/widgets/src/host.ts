// Talking to the AI app around the screen, with the standard MCP Apps SDK only.
//
// A widget never talks to our server itself: it has no token and its frame has no
// network. It asks the host (Claude, ChatGPT, ...) to call a tool, and the host
// sends that call to /mcp as the signed-in person. So a click gets exactly the
// checks a call from the model gets.

import type { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { z } from "zod";
import { OUTCOME_KEY } from "../../src/outputs";

// Zod can compile its checks with new Function(), which a locked frame forbids.
z.config({ jitless: true });

type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

export type Received<T> = { state: "waiting" } | { state: "failed"; message: string } | { state: "ready"; data: T };

const textOf = (result: ToolResult) =>
  (result.content ?? [])
    .map((c) => (c.type === "text" ? c.text : ""))
    .join("\n")
    .trim();

/** Check a tool result against the schema the server promised. The data may be missing or cut short on the way. */
export function readResult<T>(schema: z.ZodType<T>, result: ToolResult): Exclude<Received<T>, { state: "waiting" }> {
  if (result.isError) return { state: "failed", message: textOf(result) || "The server could not answer this." };
  const parsed = schema.safeParse(result.structuredContent);
  if (parsed.success) return { state: "ready", data: parsed.data };
  return { state: "failed", message: "The data for this screen didn't arrive complete. The answer in the chat still has it." };
}

/** The result of the tool call that opened this screen. */
export function useToolResult<T>(app: App, schema: z.ZodType<T>): Received<T> {
  const [received, setReceived] = useState<Received<T>>({ state: "waiting" });
  useEffect(() => {
    const onResult = (result: ToolResult) => setReceived(readResult(schema, result));
    const onCancelled = () => setReceived({ state: "failed", message: "This request was cancelled, so there is nothing to show." });
    app.addEventListener("toolresult", onResult);
    app.addEventListener("toolcancelled", onCancelled);
    return () => {
      app.removeEventListener("toolresult", onResult);
      app.removeEventListener("toolcancelled", onCancelled);
    };
  }, [app, schema]);
  return received;
}

export type CallOutcome<T> =
  | { ok: true; data: T }
  /** refused: the server said no, nothing changed. not_sent: this app can't call tools. unknown: no clear answer came back. */
  | { ok: false; why: "refused" | "not_sent" | "unknown"; message: string };

const METHOD_NOT_FOUND = -32601;

/** Ask the host to call one of our server's tools, and say clearly how it ended. */
export async function callTool<T>(app: App, schema: z.ZodType<T>, name: string, args: Record<string, unknown>): Promise<CallOutcome<T>> {
  let result: ToolResult;
  try {
    result = await app.callServerTool({ name, arguments: args });
  } catch (err) {
    if ((err as { code?: unknown }).code === METHOD_NOT_FOUND) return { ok: false, why: "not_sent", message: "This app doesn't let a screen call the server. Ask for it in the chat instead." };
    return { ok: false, why: "unknown", message: "No clear answer came back from the server." };
  }
  const read = readResult(schema, result);
  if (read.state === "ready") return { ok: true, data: read.data };
  // An error result means the server refused, unless it says it doesn't know. A
  // success we can't read is unknown too: the work may well have been done.
  const unknown = !result.isError || result._meta?.[OUTCOME_KEY] === "unknown";
  return { ok: false, why: unknown ? "unknown" : "refused", message: read.message };
}
