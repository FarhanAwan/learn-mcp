import { describe, expect, it } from "vitest";
import { call, defaultUserToken, post, rpc, text } from "./mcp";
import { connect, signUp } from "./oauth";

// The server's half of the screens: each tool names a page that exists, the page is
// complete and holds nobody's data, and the answer still works without it. The other
// half, what the pages do, is in widgets/test/.

type Tool = { name: string; description?: string; inputSchema?: unknown; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } };
type Page = { uri: string; mimeType: string; text: string; _meta?: { ui?: { csp?: Record<string, string[]>; domain?: string; permissions?: unknown } } };
const PAGES = { list_orders: "ui://stockroom/orders-table.html", get_sales_summary: "ui://stockroom/sales-chart.html", open_order_form: "ui://stockroom/order-form.html" };
const APP_PAGE = "text/html;profile=mcp-app";

const tools = async () => ((await rpc("tools/list", {})).result?.tools ?? []) as Tool[];
const read = async (uri: string, token?: string) => ((await rpc("resources/read", { uri }, uri, token)).result as unknown as { contents: Page[] }).contents[0] as Page;

describe("learn-mcp-step-10 widgets on the server", () => {
  it("links exactly three tools to a screen, each its own, and lists every page", async () => {
    const linked = Object.fromEntries((await tools()).flatMap((t) => (t._meta?.ui?.resourceUri ? [[t.name, t._meta.ui.resourceUri]] : [])));
    expect(linked).toEqual(PAGES);
    const listed = (await rpc("resources/list", {})).result?.resources as { uri: string; mimeType: string }[];
    const pages = listed.filter((r) => r.uri.startsWith("ui://"));
    expect(pages.map((r) => r.uri).sort()).toEqual(Object.values(PAGES).sort());
    expect(new Set(pages.map((r) => r.mimeType))).toEqual(new Set([APP_PAGE]));
  });

  it("says it supports MCP Apps", async () => {
    const found = (await rpc("server/discover", {})).result as { capabilities?: { extensions?: Record<string, unknown> } } | undefined;
    expect(found?.capabilities?.extensions).toHaveProperty("io.modelcontextprotocol/ui");
  });

  it("serves each page complete in one file, allowed to reach nothing outside", async () => {
    for (const uri of Object.values(PAGES)) {
      const page = await read(uri);
      expect(page.mimeType).toBe(APP_PAGE);
      expect(page.text).toMatch(/^<!doctype html>/i);
      expect(page.text).toContain('<div id="root">');
      expect(page.text).not.toMatch(/<script[^>]+\bsrc=|<link[^>]+\bhref=/i);
      expect(page.text.length).toBeLessThan(900_000);
      expect(page._meta?.ui?.csp).toEqual({ connectDomains: [], resourceDomains: [] });
      expect(page._meta?.ui?.permissions).toBeUndefined();
    }
  });

  it("gives every company the same page, with no company, person or token in it", async () => {
    const [ali, bilal] = await Promise.all([signUp("Ali"), signUp("Bilal")]);
    const [aliToken, bilalToken] = await Promise.all([connect(ali, ali.personalOrgId), connect(bilal, bilal.personalOrgId)]);
    for (const uri of Object.values(PAGES)) {
      const page = await read(uri, aliToken);
      expect(page.text).toBe((await read(uri, bilalToken)).text);
      for (const secret of [ali.personalOrgId, bilal.personalOrgId, aliToken]) expect(page.text).not.toContain(secret);
    }
  });

  it("needs a token for a page, as for everything else", async () => {
    expect((await post("resources/read", { uri: PAGES.list_orders }, null, PAGES.list_orders)).status).toBe(401);
  });

  it("uses only the standard MCP Apps names, nothing for one client only", async () => {
    // ext-apps also writes the older flat key "ui/resourceUri" for older hosts; that is part of the standard SDK.
    for (const tool of await tools()) expect(Object.keys(tool._meta ?? {}).filter((k) => /openai|anthropic|claude/i.test(k)), tool.name).toEqual([]);
    for (const uri of Object.values(PAGES)) {
      const page = await read(uri);
      expect(page.text).not.toMatch(/window\.openai|openai\/outputTemplate/);
      expect(page._meta?.ui?.domain).toBeUndefined();
    }
  });

  it("takes no company or user ID in any tool a screen calls, and refuses one that is sent", async () => {
    const used = (await tools()).filter((t) => [...Object.keys(PAGES), "create_order"].includes(t.name));
    expect(used).toHaveLength(4);
    for (const tool of used) expect(JSON.stringify(Object.keys((tool.inputSchema as { properties: object }).properties)), tool.name).not.toMatch(/org|company|tenant|user/i);
    const reply = await rpc("tools/call", { name: "open_order_form", arguments: { orgId: "another-company" } }, "open_order_form");
    expect(reply.error !== undefined || reply.result?.isError === true).toBe(true);
  });

  it("tells the model which screen answers what, and what to do without screens", async () => {
    const byName = Object.fromEntries((await tools()).map((t) => [t.name, t.description ?? ""]));
    expect(byName.list_orders).toMatch(/^Shows the orders table/);
    expect(byName.get_sales_summary).toMatch(/^Shows the sales chart/);
    expect(byName.open_order_form).toMatch(/^Shows the order form/);
    // Each points at the others, so the wrong one sends the model to the right one.
    expect(byName.list_orders).toMatch(/get_sales_summary.*open_order_form/s);
    expect(byName.get_sales_summary).toContain("list_orders");
    expect(byName.create_order).toContain("open_order_form");
    for (const name of Object.keys(PAGES)) expect(byName[name], name).toMatch(/If (it|this app) doesn't/);
  });

  it("(sanity) a tool without a screen still answers in text", async () => {
    await defaultUserToken();
    expect(text(await call("list_my_companies", {}))).not.toBe("");
  });
});
