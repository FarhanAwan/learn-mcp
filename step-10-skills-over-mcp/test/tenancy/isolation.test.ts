import { env } from "cloudflare:workers";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, type Query } from "../../src/db";
import { tenantKey } from "../../src/tenant";
import { hasDatabase, inCompany, openConnector, sql, type Which } from "../db";
import { routeMatrix, tableMatrix } from "../matrix";
import { call, META, post, rpc, text, type Reply } from "../mcp";
import { addMember, connect, connectFull, fromPage, makeEnterprise, refresh, send, signUp, type Person } from "../oauth";
import { type Company, makeCompany, PEOPLE_TOOLS, type Route, ROUTES, tracesOf } from "../routes";

// The cross-tenant suite. Two companies: SHARED lives in the common database,
// DEDICATED in its own. Each test acts as one of them and tries to reach the other
// in one particular way, and passes only if the attempt fails. Every attempt runs
// in both directions.
type Side = { me: Company; owner: Person; token: string; other: Company; which: Which };

describe.skipIf(!hasDatabase)("learn-mcp-step-10 cross-tenant suite", () => {
  let shared: Side;
  let dedicated: Side;
  let sides: Side[];

  beforeAll(async () => {
    const [sharedOwner, dedicatedOwner] = await Promise.all([signUp("Shared-Owner"), signUp("Dedicated-Owner")]);
    await makeEnterprise(dedicatedOwner.personalOrgId);
    const [a, b] = await Promise.all([
      makeCompany(sharedOwner.personalOrgId, "ONLY-SHARED", "2024", 2),
      makeCompany(dedicatedOwner.personalOrgId, "ONLY-DEDICATED", "2023", 3, "enterprise"),
    ]);
    const [tokenA, tokenB] = await Promise.all([connect(sharedOwner, a.orgId), connect(dedicatedOwner, b.orgId)]);
    shared = { me: a, owner: sharedOwner, token: tokenA, other: b, which: "shared" };
    dedicated = { me: b, owner: dedicatedOwner, token: tokenB, other: a, which: "enterprise" };
    sides = [shared, dedicated];
  }, 120_000);

  const leaks = (reply: unknown, other: Company) => tracesOf(other).filter((trace) => JSON.stringify(reply).includes(trace));
  const refused = (reply: Reply) => reply.error !== undefined || reply.result?.isError === true;
  const ordersIn = async (orgId: string, which: Which) => (await sql<{ n: number }>("SELECT count(*)::int AS n FROM sales.orders WHERE org_id = $1", [orgId], which))[0]?.n;

  it("keeps each company's rows in its own database only", async () => {
    expect([await ordersIn(shared.me.orgId, "shared"), await ordersIn(shared.me.orgId, "enterprise")]).toEqual([257, 0]);
    expect([await ordersIn(dedicated.me.orgId, "enterprise"), await ordersIn(dedicated.me.orgId, "shared")]).toEqual([258, 0]);
  });

  it("every tool: each company gets its own rows and nothing of the other's", { timeout: 240_000 }, async () => {
    for (const { me, token, other } of sides) {
      const through = async (route: Route) => {
        const result = await call(route.tool, route.args(me), token);
        if (result.isError) throw new Error(text(result));
        return result;
      };
      expect(await routeMatrix(through, ROUTES, me, other)).toEqual([]);
    }
  });

  it("writes an order into the caller's own database", async () => {
    for (const { me, token, which } of sides) {
      const before = [await ordersIn(me.orgId, "shared"), await ordersIn(me.orgId, "enterprise")];
      const saved = await call("create_order", { customer: `${me.mark} Shop`, items: [{ product: `${me.mark} Product`, quantity: 1 }] }, token);
      expect(saved.isError, text(saved)).toBeFalsy();
      const after = [await ordersIn(me.orgId, "shared"), await ordersIn(me.orgId, "enterprise")];
      expect(after.map((n, i) => (n ?? 0) - (before[i] ?? 0))).toEqual(which === "shared" ? [1, 0] : [0, 1]);
    }
  });

  it("a guessed order number: the same answer as for a number nobody has", async () => {
    const add = (c: Company, id: number, which: Which) =>
      sql("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, 900, $3::date)", [c.orgId, id, `${c.year}-05-05`], which);
    await add(shared.me, 910_001, "shared");
    await add(dedicated.me, 910_002, "enterprise");
    // A third company in the SAME database as SHARED: there, only the filter and the policies keep them apart.
    const neighbour = await signUp("Neighbour");
    await makeCompany(neighbour.personalOrgId, "ONLY-NEIGHBOUR", "2022", 1);
    const neighbourToken = await connect(neighbour, neighbour.personalOrgId);
    const guesses: [string, number][] = [[shared.token, 910_002], [dedicated.token, 910_001], [neighbourToken, 910_001], [neighbourToken, 900_002]];
    for (const [token, theirs] of guesses) {
      const guess = await call("get_order", { orderId: theirs }, token);
      const nobody = await call("get_order", { orderId: 999_999 }, token);
      expect([guess.isError, nobody.isError]).toEqual([true, true]);
      expect(text(guess).replaceAll(String(theirs), "N")).toBe(text(nobody).replaceAll("999999", "N"));
    }
    // The order is really there, for its own company.
    expect((await call("get_order", { orderId: 910_001 }, shared.token)).isError).toBeFalsy();
  });

  it("a page bookmark borrowed from the other company still pages through your own orders", async () => {
    for (const side of sides) {
      const theirs = (await call("list_orders", { limit: 5 }, (side === shared ? dedicated : shared).token)).structuredContent as { nextCursor: string };
      const reply = await call("list_orders", { limit: 50, cursor: theirs.nextCursor }, side.token);
      expect(reply.isError, text(reply)).toBeFalsy();
      expect(leaks(reply, side.other), side.me.mark).toEqual([]);
    }
  });

  it("no tool has an input for a company or a person's ID, and every tool refuses one that is slipped in", { timeout: 120_000 }, async () => {
    const tools = (await rpc("tools/list", {}, undefined, shared.token)).result?.tools as unknown as { name: string; inputSchema: { additionalProperties?: boolean } }[];
    // A new tool has to join the matrix or the people tools, so it can't miss this suite.
    expect(tools.map((t) => t.name).sort()).toEqual([...new Set(ROUTES.map((r) => r.tool)), ...PEOPLE_TOOLS].sort());
    const people: Record<string, Record<string, unknown>> = { invite_member: { email: "smuggle@example.com" }, remove_member: { email: "smuggle@example.com" } };
    for (const tool of tools) {
      expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(/"(org|organization|tenant|company|user|member|account)(_?id)?"\s*:/i);
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
      for (const { me, token, other } of sides) {
        const args = people[tool.name] ?? ROUTES.find((r) => r.tool === tool.name)?.args(me) ?? {};
        for (const key of ["org_id", "orgId", "tenant", "companyId", "userId"]) {
          const reply = await rpc("tools/call", { name: tool.name, arguments: { ...args, [key]: other.orgId } }, tool.name, token);
          expect(refused(reply), `${tool.name} with ${key} as ${me.mark}`).toBe(true);
          expect(leaks(reply, other)).toEqual([]);
        }
      }
    }
  });

  it("a company named in a header, in the address or in _meta is ignored", async () => {
    for (const { me, token, other } of sides) {
      const response = await send(`/mcp?org_id=${other.orgId}&tenant=${other.orgId}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/call",
          "Mcp-Name": "get_company_settings",
          "X-Org-Id": other.orgId,
          "X-Tenant-Id": other.orgId,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_company_settings", arguments: {}, _meta: { ...META, tenant: other.orgId, orgId: other.orgId } } }),
      });
      const body = await response.text();
      expect(body).toContain(String(me.threshold));
      expect(body).not.toContain(String(other.threshold));
    }
  });

  it("resources: the settings and three screens, with no company in any address, and guessed addresses find nothing", async () => {
    for (const { me, token, other } of sides) {
      const listed = (await rpc("resources/list", {}, undefined, token)).result as unknown as { resources: { uri: string }[] };
      // The screens are the same page for everybody (test/widgets.test.ts); only the settings hold data.
      expect(listed.resources.map((r) => r.uri).sort()).toEqual(["company://settings", "ui://stockroom/order-form.html", "ui://stockroom/orders-table.html", "ui://stockroom/sales-chart.html"]);
      const own = await rpc("resources/read", { uri: "company://settings" }, "company://settings", token);
      expect(JSON.stringify(own)).toContain(String(me.threshold));
      expect(leaks(own, other)).toEqual([]);
      // No shared cache may hand this answer to somebody else.
      expect(own.result).toMatchObject({ cacheScope: "private" });
      const guesses = [`company://${other.orgId}/settings`, `company://settings/${other.orgId}`, `company://settings?org_id=${other.orgId}`, `note://${other.orgId}/1`, "order://910001", `org:${other.orgId}:settings`, `ui://stockroom/orders-table.html?org_id=${other.orgId}`, `ui://${other.orgId}/orders-table.html`];
      for (const uri of guesses) {
        const body = await (await post("resources/read", { uri }, token, uri)).text();
        // Refused, or at most the caller's own settings. Never the other company's.
        expect(tracesOf(other).filter((t) => body.includes(t)), uri).toEqual([]);
        if (!body.includes(String(me.threshold))) expect(body, uri).toContain('"error"');
      }
    }
  });

  it("prompts: none. Resource templates: only the skill files (add one, and this test asks you to bring it into the suite)", async () => {
    const list = async (method: string) => ((await (await post(method, {}, shared.token)).json()) as { result?: Record<string, unknown[] | undefined> }).result;
    expect((await list("prompts/list"))?.prompts ?? []).toEqual([]);
    // test/tenancy/skills.test.ts covers what is behind this one.
    const templates = ((await list("resources/templates/list"))?.resourceTemplates ?? []) as { uriTemplate: string }[];
    expect(templates.map((t) => t.uriTemplate)).toEqual(["skill://{+path}"]);
  });

  it("KV: each company reads its own key only, even when the other's holds something", async () => {
    const planted = JSON.stringify({ currency: "USD", fiscalYearStartMonth: 2, salesThreshold: 123_456.78, source: "saved" });
    for (const { me, token, other } of sides) {
      await env.SETTINGS_CACHE.delete(tenantKey(me, "settings"));
      for (const key of [tenantKey(other, "settings"), "settings"]) await env.SETTINGS_CACHE.put(key, planted);
      expect((await call("get_company_settings", {}, token)).structuredContent).toMatchObject({ salesThreshold: me.threshold });
      for (const key of [tenantKey(other, "settings"), "settings"]) await env.SETTINGS_CACHE.delete(key);
    }
    const keys = (await env.SETTINGS_CACHE.list()).keys.map((k) => k.name);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).toMatch(/^org:[^:]+:/);
  });

  it("a query with its WHERE clause removed: row-level security still shows one company", { timeout: 60_000 }, async () => {
    // Put a second company's rows into the dedicated database too, so there is something to leak.
    const intruder = await makeCompany(`intruder-${crypto.randomUUID().slice(0, 8)}`, "ONLY-INTRUDER", "2021", 1, "enterprise");
    for (const me of [shared.me, dedicated.me, intruder]) {
      for (const table of ["sales.orders", "sales.customers", "sales.company_settings", "staging.flat_sales"]) {
        expect(await forTenant(me, (query) => query(`SELECT DISTINCT org_id FROM ${table}`)), `${me.mark} ${table}`).toEqual([{ org_id: me.orgId }]);
      }
    }
  });

  it("forgets the company when the transaction ends, so a reused connection can't hand it to the next caller", async () => {
    // Hyperdrive lends one database connection to one company after another. The
    // company must be set for one transaction only (set_config's third argument).
    for (const { me } of sides) {
      const after = await forTenant(me, async (query) => {
        const during = await query<{ company: string | null }>("SELECT current_setting('app.tenant_id', true) AS company");
        expect(during).toEqual([{ company: me.orgId }]);
        // End the transaction here, start another, and look again.
        await query("COMMIT");
        await query("BEGIN READ ONLY");
        return query<{ company: string | null }>("SELECT current_setting('app.tenant_id', true) AS company");
      });
      // Never set (null) and set-then-forgotten ("") both mean: no company.
      expect([null, ""]).toContain(after[0]?.company);
    }
  });

  describe("the dedicated database", () => {
    let connection: pg.Client;
    beforeAll(async () => {
      connection = await openConnector("enterprise");
    });
    afterAll(async () => {
      await connection?.end();
    });

    it("has the same row-level security on every table, for every kind of statement", { timeout: 180_000 }, async () => {
      const stranger = await makeCompany(`stranger-${crypto.randomUUID().slice(0, 8)}`, "ONLY-STRANGER", "2020", 1, "enterprise");
      expect(await tableMatrix((orgId, work) => inCompany(connection, orgId, work), dedicated.me, stranger)).toEqual([]);
      expect(await tableMatrix((orgId, work) => inCompany(connection, orgId, work), stranger, dedicated.me)).toEqual([]);
    });

    it("shows nothing to a company that a wrong routing row sends there, and the other way round", async () => {
      const everything = (query: Query) => query("SELECT 1 FROM sales.orders");
      expect(await forTenant({ orgId: shared.me.orgId, database: dedicated.me.database }, everything)).toEqual([]);
      expect(await forTenant({ orgId: dedicated.me.orgId, database: shared.me.database }, everything)).toEqual([]);
      await expect(forTenant({ orgId: shared.me.orgId, database: "SOMETHING_ELSE" }, everything)).rejects.toThrow();
    });
  });

  it("switching to a company you don't belong to: refused by the picker, the sign-in flow and a changed token", async () => {
    for (const { owner, token, other } of sides) {
      expect((await fromPage(owner, "/api/auth/organization/set-active", { organizationId: other.orgId })).status).toBeGreaterThanOrEqual(400);
      await expect(connect(owner, other.orgId)).rejects.toThrow();
      // Swap the company inside the token: the signature no longer fits.
      const [head, body, signature] = token.split(".") as [string, string, string];
      const claims = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
      const forged = btoa(JSON.stringify({ ...claims, tenant: other.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      expect((await post("tools/list", {}, `${head}.${forged}.${signature}`)).status).toBe(401);
    }
  });

  it("a person in both companies: each connection shows only the company it was made for", async () => {
    const both = await signUp("Both");
    await addMember(shared.me.orgId, both.userId, "member");
    await addMember(dedicated.me.orgId, both.userId, "admin");
    // One after the other in the same browser, the way a real person switches.
    const tokens = [await connect(both, shared.me.orgId), await connect(both, dedicated.me.orgId)] as const;
    const answers = await Promise.all(
      tokens.map(async (token) => ({
        orders: await call("list_orders", { product: "only" }, token),
        settings: await call("get_company_settings", {}, token),
        members: await call("list_company_members", {}, token),
      })),
    );
    for (const [i, side] of sides.entries()) {
      expect(JSON.stringify(answers[i])).toContain(side.me.mark);
      expect(leaks(answers[i], side.other)).toEqual([]);
    }
    // A role counts only in its own company.
    expect(answers.map((a) => a.members.isError === true)).toEqual([true, false]);
  });

  it("access after removal: gone on the next call, for a shared and a dedicated company", async () => {
    for (const { me, token } of sides) {
      const person = await signUp("Leaver");
      await addMember(me.orgId, person.userId, "member");
      const theirs = await connectFull(person, me.orgId);
      expect((await call("list_orders", { limit: 1 }, theirs.access_token)).isError).toBeFalsy();
      const removed = await call("remove_member", { email: person.email }, token);
      expect(removed.isError, text(removed)).toBeFalsy();
      const requests: [string, Record<string, unknown>, string?][] = [
        ["tools/call", { name: "list_orders", arguments: {} }, "list_orders"],
        ["tools/list", {}],
        ["resources/read", { uri: "company://settings" }, "company://settings"],
        // What the buttons on an open screen send: the screen is still in the chat, the right is gone.
        ["tools/call", { name: "create_order", arguments: { customer: `${me.mark} Shop`, items: [{ product: `${me.mark} Product`, quantity: 1 }] } }, "create_order"],
        ["tools/call", { name: "open_order_form", arguments: {} }, "open_order_form"],
        ["resources/read", { uri: "ui://stockroom/orders-table.html" }, "ui://stockroom/orders-table.html"],
      ];
      for (const [method, params, name] of requests) expect((await post(method, params, theirs.access_token, name)).status, method).toBe(401);
      expect((await refresh(theirs.refresh_token, theirs.client)).status).toBeGreaterThanOrEqual(400);
      await expect(connect(person, me.orgId)).rejects.toThrow();
    }
  });

  it("a closed company: every call and every refresh is refused, and nobody can connect to it", async () => {
    const owner = await signUp("Closing");
    const tokens = await connectFull(owner, owner.personalOrgId);
    expect((await post("tools/list", {}, tokens.access_token)).status).toBe(200);
    await env.AUTH_DB.prepare("UPDATE tenants SET status = 'closed' WHERE org_id = ?1").bind(owner.personalOrgId).run();
    expect((await post("tools/list", {}, tokens.access_token)).status).toBe(401);
    expect((await refresh(tokens.refresh_token, tokens.client)).status).toBeGreaterThanOrEqual(400);
    expect(await (await send("/select-company", { jar: owner.jar })).text()).not.toContain(owner.personalOrgId);
    await expect(connect(owner, owner.personalOrgId)).rejects.toThrow();
  });

  it("forty calls at the same time from both companies: no answer crosses over", { timeout: 120_000 }, async () => {
    const answers = await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        const side = sides[i % 2] as Side;
        return { side, reply: await (i % 4 < 2 ? call("list_orders", { product: "only" }, side.token) : call("get_company_settings", {}, side.token)) };
      }),
    );
    for (const { side, reply } of answers) {
      expect(reply.isError, text(reply)).toBeFalsy();
      expect(tracesOf(side.me).some((t) => JSON.stringify(reply).includes(t))).toBe(true);
      expect(leaks(reply, side.other)).toEqual([]);
    }
  });
});
