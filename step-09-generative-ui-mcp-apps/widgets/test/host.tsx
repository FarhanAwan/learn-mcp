// A host for the tests: the SDK's AppBridge, the same code real hosts are built on,
// joined to the screen by an in-memory line instead of a frame.
import { App } from "@modelcontextprotocol/ext-apps";
import { AppBridge, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-bridge";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach } from "vitest";
import { Screen } from "../src/screen";

afterEach(cleanup);

export type Result = { content?: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, unknown> };
export type Call = { name: string; arguments?: Record<string, unknown> };
type Options = {
  onCall?: (call: Call) => Promise<Result> | Result;
  context?: McpUiHostContext;
  capabilities?: ConstructorParameters<typeof AppBridge>[2];
  onViewState?: (state: unknown) => void;
};

export const ok = (structuredContent: Record<string, unknown>): Result => ({ content: [{ type: "text", text: "text answer" }], structuredContent });
export const refused = (text: string, _meta?: Record<string, unknown>): Result => ({ isError: true, content: [{ type: "text", text }], ...(_meta ? { _meta } : {}) });

/** Show a screen as a host would: connect, then hand over the result of the tool call that opened it. */
export async function show(view: (app: App) => ReactNode, result: Result | null, options: Options = {}) {
  const [hostSide, appSide] = InMemoryTransport.createLinkedPair();
  const calls: Call[] = [];
  const told: string[] = [];
  const bridge = new AppBridge(null, { name: "test host", version: "1" }, options.capabilities ?? { serverTools: {}, updateModelContext: { text: {} } }, { hostContext: options.context ?? {} });
  if (options.onCall) {
    bridge.oncalltool = async (params) => {
      calls.push({ name: params.name, arguments: params.arguments });
      return (await options.onCall?.(params as Call)) as never;
    };
  }
  bridge.onupdatemodelcontext = async (params) => {
    told.push(JSON.stringify(params));
    return {};
  };
  bridge.onsetviewstate = async (params) => {
    options.onViewState?.(params.state);
    return {};
  };
  const ready = new Promise<void>((resolve) => {
    bridge.oninitialized = () => resolve();
  });
  await bridge.connect(hostSide);
  const app = new App({ name: "test", version: "1" }, {}, { autoResize: false });
  const page = render(
    <Screen app={app} label="Test screen" transport={appSide}>
      {view(app)}
    </Screen>,
  );
  await act(async () => {
    await ready;
    if (result) await bridge.sendToolResult(result as never);
  });
  return { page, bridge, calls, told };
}
