import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/settings";
import { tenantKey } from "../../src/tenant";
import { hasDatabase, sql } from "../db";
import { call, post, rpc, text } from "../mcp";
import { addMember, connect, connectFull, fromPage, refresh, send, signUp, verifyEmail, type Person } from "../oauth";

const settingsOf = async (token: string) => (await call("get_company_settings", {}, token)).structuredContent as Record<string, unknown>;
const invitationsTo = async (email: string) =>
  (await env.AUTH_DB.prepare("SELECT id, role, status FROM invitation WHERE email = ?1 ORDER BY createdAt").bind(email).all<{ id: string; role: string; status: string }>()).results;
const page = async (person: Person, path: string) => (await send(path, { jar: person.jar, headers: { Accept: "text/html" } })).text();

describe.skipIf(!hasDatabase)("learn-mcp-step-10 company settings", () => {
  let orgId: string;
  let adminToken: string;
  let memberToken: string;
  beforeAll(async () => {
    const [admin, member] = await Promise.all([signUp("Set-Admin"), signUp("Set-Member")]);
    orgId = admin.personalOrgId;
    await addMember(orgId, member.userId, "member");
    [adminToken, memberToken] = await Promise.all([connect(admin, orgId), connect(member, orgId)]);
  });

  it("starts on the defaults and says so", async () => {
    expect(await settingsOf(memberToken)).toMatchObject({ ...DEFAULT_SETTINGS, source: "defaults" });
  });

  it("refuses a change by a member with a clear 403, and changes nothing", async () => {
    const refused = await call("update_company_settings", { currency: "AED" }, memberToken);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("Forbidden (403)");
    expect(text(refused)).toContain('"member"');
    expect(await sql("SELECT 1 FROM sales.company_settings WHERE org_id = $1", [orgId])).toEqual([]);
  });

  it("saves an admin's change, keeps the other settings, and clears the cached copy", async () => {
    const key = tenantKey({ orgId }, "settings");
    await settingsOf(memberToken);
    expect(await env.SETTINGS_CACHE.get(key)).toContain("defaults");
    const saved = await call("update_company_settings", { salesThreshold: 20_000.5 }, adminToken);
    expect(saved.isError, text(saved)).toBeFalsy();
    expect(saved.structuredContent).toMatchObject({ ...DEFAULT_SETTINGS, salesThreshold: 20_000.5, source: "saved" });
    expect(await env.SETTINGS_CACHE.get(key)).toBeNull();
    // Another person in the company sees it on their next call.
    expect(await settingsOf(memberToken)).toMatchObject({ salesThreshold: 20_000.5, source: "saved" });
    await call("update_company_settings", { fiscalYearStartMonth: 1, currency: "AED" }, adminToken);
    expect(await settingsOf(memberToken)).toMatchObject({ currency: "AED", fiscalYearStartMonth: 1, salesThreshold: 20_000.5 });
  });

  it("uses the settings: currency label, large orders (strictly over), and the financial year", async () => {
    await sql("SELECT sales.copy_demo_company($1)", [orgId]);
    const [big] = await sql<{ id: number; total: number }>(
      "SELECT order_id AS id, sum(quantity * unit_price)::float8 AS total FROM sales.order_items WHERE org_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 1",
      [orgId],
    );
    if (!big) throw new Error("The demo data has no orders.");
    await call("update_company_settings", { salesThreshold: big.total }, adminToken);
    const exactly = await call("get_order", { orderId: big.id }, memberToken);
    expect(exactly.structuredContent).toMatchObject({ large: false, currency: "AED", total: big.total });
    expect(text(exactly)).toContain("total AED");
    await call("update_company_settings", { salesThreshold: big.total - 1, fiscalYearStartMonth: 7 }, adminToken);
    expect((await call("get_order", { orderId: big.id }, memberToken)).structuredContent).toMatchObject({ large: true });
    const year = (await call("get_sales_summary", { groupBy: "month", period: "this_fiscal_year" }, memberToken)).structuredContent as { period: { from: string } };
    expect(year.period.from).toMatch(/^\d{4}-07-01$/);
  });

  it("refuses settings that make no sense", async () => {
    for (const bad of [{ currency: "pkr" }, { currency: "ZZZ" }, { fiscalYearStartMonth: 13 }, { fiscalYearStartMonth: 1.5 }, { salesThreshold: 0 }, { salesThreshold: 10.001 }, { orgId: "x" }]) {
      const reply = await rpc("tools/call", { name: "update_company_settings", arguments: bad }, "update_company_settings", adminToken);
      expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(bad)).toBe(true);
    }
  });

  it("still answers from the database when the cached copy is broken", async () => {
    const before = await settingsOf(adminToken);
    await env.SETTINGS_CACHE.put(tenantKey({ orgId }, "settings"), JSON.stringify({ currency: "<b>", source: "saved" }));
    expect(await settingsOf(adminToken)).toEqual(before);
  });
});

describe("learn-mcp-step-10 a company's people", () => {
  let admin: Person;
  let member: Person;
  let adminToken: string;
  let memberToken: string;
  beforeAll(async () => {
    [admin, member] = await Promise.all([signUp("Boss"), signUp("Clerk")]);
    await addMember(admin.personalOrgId, member.userId, "member");
    [adminToken, memberToken] = await Promise.all([connect(admin, admin.personalOrgId), connect(member, admin.personalOrgId)]);
  });
  const companiesOf = async (token: string) =>
    (await call("list_my_companies", {}, token)).structuredContent as { companies: { name: string; role: string; current: boolean }[]; toSwitch: string };

  it("lists a person's own companies, marks the current one, and says how to change", async () => {
    const { companies, toSwitch } = await companiesOf(memberToken);
    expect(companies.map((c) => [c.role, c.current]).sort()).toEqual([["admin", false], ["member", true]]);
    expect(toSwitch).toContain("connect it again");
    // The admin isn't in the clerk's own company and isn't told about it.
    expect((await companiesOf(adminToken)).companies).toHaveLength(1);
  });

  it("refuses invite_member and remove_member to a member with a 403", async () => {
    for (const [tool, email] of [["invite_member", "new@example.com"], ["remove_member", admin.email]] as const) {
      const refused = await call(tool, { email }, memberToken);
      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain("Forbidden (403)");
    }
    expect(await invitationsTo("new@example.com")).toEqual([]);
  });

  it("refuses admin tools to an admin who was demoted since they connected", async () => {
    const dave = await signUp("Demoted");
    await addMember(admin.personalOrgId, dave.userId, "admin");
    const token = await connect(dave, admin.personalOrgId);
    expect((await call("list_company_members", {}, token)).isError).toBeFalsy();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(dave.userId, admin.personalOrgId).run();
    const tries: [string, Record<string, unknown>][] = [
      ["list_company_members", {}],
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: member.email }],
      ["update_company_settings", { currency: "USD" }],
    ];
    for (const [tool, args] of tries) expect(text(await call(tool, args, token)), tool).toContain("Forbidden (403)");
  });

  it("says the same thing about an address with an account and one without", async () => {
    const other = await signUp("Has-Account");
    const answer = async (tool: string, email: string) => text(await call(tool, { email }, adminToken)).replaceAll(email, "X").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, "T");
    for (const tool of ["invite_member", "remove_member"]) expect(await answer(tool, other.email)).toBe(await answer(tool, "nobody-yet@example.com"));
  });

  it("invites once, and replaces the invitation when the role changes", async () => {
    const email = "twice@example.com";
    const first = (await call("invite_member", { email: "Twice@Example.com" }, adminToken)).structuredContent as { acceptAt: string };
    expect(first).toMatchObject({ email, role: "member", alreadyInvited: false });
    expect(new URL(first.acceptAt).pathname).toBe("/invitations");
    expect((await call("invite_member", { email }, adminToken)).structuredContent).toMatchObject({ alreadyInvited: true });
    await call("invite_member", { email, role: "admin" }, adminToken);
    expect((await invitationsTo(email)).map((i) => `${i.role} ${i.status}`).sort()).toEqual(["admin pending", "member canceled"]);
    expect(text(await call("invite_member", { email: member.email }, adminToken))).toContain("already in your company");
  });

  it("lets only a signed-in person with that VERIFIED email accept, and only once", async () => {
    const [guest, other] = await Promise.all([signUp("Guest"), signUp("Other")]);
    await verifyEmail(other);
    await call("invite_member", { email: guest.email }, adminToken);
    const invitationId = (await invitationsTo(guest.email))[0]?.id as string;
    const accept = async (person: Person) => (await fromPage(person, "/api/auth/organization/accept-invitation", { invitationId })).status;

    // Nobody signed in: the page sends them to sign in first.
    const signedOut = await send("/invitations");
    expect([signedOut.status, new URL(signedOut.headers.get("location") as string).pathname]).toEqual([302, "/sign-in"]);
    // Somebody else, even with a verified email of their own.
    expect(await page(other, "/invitations")).toContain("no open invitations");
    expect(await accept(other)).toBe(403);
    // The right address, not verified: the page doesn't even say there is an invitation.
    expect(await page(guest, "/invitations")).toContain("isn't verified yet");
    expect(await page(guest, "/invitations")).not.toContain("invites you as");
    expect(await accept(guest)).toBe(403);
    await expect(connect(guest, admin.personalOrgId)).rejects.toThrow();

    await verifyEmail(guest);
    expect(await page(guest, "/invitations")).toContain("invites you as member");
    expect(await accept(guest)).toBe(200);
    expect(await accept(guest)).toBeGreaterThanOrEqual(400);
    const { companies } = await companiesOf(await connect(guest, admin.personalOrgId));
    expect(companies.find((c) => c.current)?.role).toBe("member");
  });

  it("removes a member: their next call and refresh fail, and the old refresh token stays dead if they come back", async () => {
    const erin = await signUp("Erin");
    await addMember(admin.personalOrgId, erin.userId, "admin");
    const before = await connectFull(erin, admin.personalOrgId);
    const own = await connect(erin, erin.personalOrgId);
    await call("invite_member", { email: "friend-of-erin@example.com" }, before.access_token);

    const removed = await call("remove_member", { email: erin.email }, adminToken);
    expect(removed.isError, text(removed)).toBeFalsy();
    expect((await post("tools/list", {}, before.access_token)).status).toBe(401);
    expect((await refresh(before.refresh_token, before.client)).status).toBeGreaterThanOrEqual(400);
    // Invitations they sent end too, and their own company isn't touched.
    expect((await invitationsTo("friend-of-erin@example.com")).map((i) => i.status)).toEqual(["canceled"]);
    expect((await post("tools/list", {}, own)).status).toBe(200);

    await addMember(admin.personalOrgId, erin.userId, "member");
    expect((await refresh(before.refresh_token, before.client)).status).toBeGreaterThanOrEqual(400);
  });

  it("never leaves a company without an admin", async () => {
    expect(text(await call("remove_member", { email: admin.email }, adminToken))).toContain("can't remove yourself");
  });

  it("doesn't let a signed-in person create a company through the sign-in API", async () => {
    expect((await fromPage(admin, "/api/auth/organization/create", { name: "Second", slug: "second" })).status).toBe(403);
  });
});
