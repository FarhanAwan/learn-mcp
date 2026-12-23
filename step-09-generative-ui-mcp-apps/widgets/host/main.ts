// The page of the local test host. The host side is the SDK's AppBridge, and the
// frame is as strict as the spec's default: scripts only, its own null origin, and
// no network at all.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import orderForm from "../dist/order-form.html?raw";
import ordersTable from "../dist/orders-table.html?raw";
import salesChart from "../dist/sales-chart.html?raw";
import { formData, NASTY, ordersPage, savedOrder, summary } from "../test/samples";

type Result = Record<string, unknown>;
const NO_NETWORK = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'";
const ok = (structuredContent: object): Result => ({ content: [{ type: "text", text: "text answer" }], structuredContent });
const failed = (text: string, _meta?: object): Result => ({ isError: true, content: [{ type: "text", text }], ...(_meta ? { _meta } : {}) });

const WIDGETS = {
  "orders-table": { html: ordersTable, tool: "list_orders", args: {} },
  "sales-chart": { html: salesChart, tool: "get_sales_summary", args: { groupBy: "month" } },
  "order-form": { html: orderForm, tool: "open_order_form", args: { customer: "Fresh Basket", items: [{ product: "Saffron 1g", quantity: 3 }] } },
};
const CHOICES = {
  widget: Object.keys(WIDGETS),
  state: ["normal", "empty", "page code in the data", "error", "waiting", "next call refused", "next call lost"],
  theme: ["light", "dark"],
  width: ["720", "375"],
};

const params = new URLSearchParams(location.search);
const pick = (name: keyof typeof CHOICES) => params.get(name) ?? (CHOICES[name][0] as string);
const live = params.has("live");
const bar = document.getElementById("bar") as HTMLElement;
const log = document.getElementById("log") as HTMLElement;
const frame = document.getElementById("frame") as HTMLIFrameElement;
for (const [name, options] of Object.entries(CHOICES)) {
  const select = document.createElement("select");
  for (const o of options) select.add(new Option(o, o, false, o === pick(name as keyof typeof CHOICES)));
  select.onchange = () => {
    params.set(name, select.value);
    location.search = params.toString();
  };
  const label = document.createElement("label");
  label.append(name, select);
  bar.append(label);
}
const note = (what: string, value: unknown) => log.append(`${what} ${JSON.stringify(value)}\n`);

/** Call a tool on the real local server, as the person the token belongs to. */
let id = 1;
async function callServer(name: string, args: unknown): Promise<Result> {
  const response = await fetch("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": name },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: id++,
      method: "tools/call",
      params: { name, arguments: args, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "widget-test-host", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } },
    }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const reply = (await response.json()) as { result?: Result; error?: { message: string } };
  if (!reply.result) throw new Error(reply.error?.message ?? "no result");
  return reply.result;
}

function sample(widget: string): Result | null {
  const state = pick("state");
  if (state === "waiting") return null;
  if (state === "error") return failed("The company's database didn't answer just now (it may be waking up). Nothing was changed. Wait a few seconds and try the same call again.");
  const nasty = state === "page code in the data";
  if (widget === "orders-table") {
    const page = ordersPage(0, 5, state === "empty" ? 0 : 12);
    if (nasty && page.orders[0]) page.orders[0].customer = NASTY;
    return ok(page);
  }
  if (widget === "sales-chart") {
    const s = summary(nasty ? "product" : "month");
    if (nasty && s.rows[0]) s.rows[0].product = NASTY;
    return ok(state === "empty" ? { ...s, rows: [], totals: { orders: 0, units: 0, revenue: 0 } } : s);
  }
  if (state === "empty") return ok(formData());
  return ok(formData({ prefill: { customer: "Fresh Basket", items: [{ product: "Saffron 1g", quantity: 3 }] }, notFound: nasty ? [NASTY] : [] }));
}

const widget = WIDGETS[pick("widget") as keyof typeof WIDGETS];
const theme = pick("theme") as "light" | "dark";
document.body.classList.toggle("dark", theme === "dark");
frame.style.width = `${pick("width")}px`;

const bridge = new AppBridge(null, { name: "local test host", version: "1" }, { serverTools: {}, updateModelContext: { text: {} } }, { hostContext: { theme, displayMode: "inline" } });
bridge.onsizechange = ({ height }) => {
  if (height) frame.style.height = `${height}px`;
};
bridge.onupdatemodelcontext = async (p) => {
  note("told the model:", p.content);
  return {};
};
bridge.oncalltool = async ({ name, arguments: args }) => {
  note("called", { name, arguments: args });
  if (live) return (await callServer(name, args)) as never;
  await new Promise((r) => setTimeout(r, 400));
  if (pick("state") === "next call refused") return failed("You have no access to this company any more.") as never;
  if (pick("state") === "next call lost") throw new Error("The connection to the server was lost.");
  if (name === "list_orders") return ok(ordersPage(Number(String(args?.cursor).slice(-1)))) as never;
  if (name === "get_sales_summary") return ok(summary(args?.groupBy as "month")) as never;
  return ok(savedOrder()) as never;
};
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: widget.args });
  const result = live ? await callServer(widget.tool, widget.args) : sample(pick("widget"));
  if (result) await bridge.sendToolResult(result as never);
};

const target = frame.contentWindow as Window;
await bridge.connect(new PostMessageTransport(target, target));
frame.srcdoc = widget.html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${NO_NETWORK}">`);
