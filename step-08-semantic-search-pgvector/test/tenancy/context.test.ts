import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { databaseFor } from "../../src/router";
import { isAdmin, loadTenant, openEnvelope, resolveTenant, sealEnvelope, tenantKey, tenantObjectName, type TenantContext } from "../../src/tenant";
import { addMember, makeEnterprise, signUp, type Person } from "../oauth";

// The server's own source as text, to check which files may know about tiers and databases.
// (Vite fills this in at build time. Its types are not part of this project, hence the cast.)
const SOURCE = (import.meta as unknown as { glob: (pattern: string, options: object) => Record<string, string> }).glob("../../src/*.ts", { query: "?raw", import: "default", eager: true });

const ctx: TenantContext = { orgId: "org1", userId: "user1", role: "member", tier: "shared", database: "HYPERDRIVE" };

describe("learn-mcp-step-08 tenant-scoped names", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org1:settings");
    expect(tenantKey(ctx, "user", "user1", "draft")).toBe("org:org1:user:user1:draft");
    expect(tenantKey({ ...ctx, orgId: "org2" }, "settings")).not.toBe(tenantKey(ctx, "settings"));
  });

  it("can't be tricked into another company's key by a part that holds a separator", () => {
    expect(tenantKey(ctx, "a:b")).not.toBe(tenantKey(ctx, "a", "b"));
    expect(tenantKey({ ...ctx, orgId: "org1:settings" }, "x")).not.toBe(tenantKey(ctx, "settings", "x"));
    expect(() => tenantKey({ ...ctx, orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
  });

  it("names a Durable Object per person in a company, or per company", () => {
    expect(tenantObjectName(ctx)).toBe("org:org1:user:user1");
    expect(tenantObjectName(ctx, "company")).toBe("org:org1");
    // The same person in two companies gets two objects.
    expect(tenantObjectName({ ...ctx, orgId: "org2" })).not.toBe(tenantObjectName(ctx));
  });
});

describe("learn-mcp-step-08 tenant context", () => {
  let alice: Person;
  let bob: Person;
  beforeAll(async () => {
    [alice, bob] = await Promise.all([signUp("Ctx-Alice"), signUp("Ctx-Bob")]);
    await addMember(alice.personalOrgId, bob.userId, "member");
  });
  const load = (person: Person, orgId: string) => loadTenant(env.AUTH_DB, person.userId, orgId);

  it("holds the company, the person, their role there and the tier", async () => {
    expect(await load(alice, alice.personalOrgId)).toEqual({ orgId: alice.personalOrgId, userId: alice.userId, role: "admin", tier: "shared", database: "HYPERDRIVE" });
    // The same person has another role in another company.
    expect((await load(bob, alice.personalOrgId))?.role).toBe("member");
    expect((await load(bob, bob.personalOrgId))?.role).toBe("admin");
  });

  it("comes from the token's claims only, and is refused without both of them", async () => {
    const claims = { sub: alice.userId, tenant: alice.personalOrgId };
    expect((await resolveTenant(env.AUTH_DB, claims))?.orgId).toBe(alice.personalOrgId);
    const bad = [{}, { sub: alice.userId }, { tenant: alice.personalOrgId }, { ...claims, tenant: "" }, { ...claims, tenant: [alice.personalOrgId] }, { ...claims, tenant: bob.personalOrgId }];
    for (const [i, each] of bad.entries()) expect(await resolveTenant(env.AUTH_DB, each), `case ${i}`).toBeNull();
  });

  it("refuses a company that isn't in the tenants table, instead of sending it to the shared database", async () => {
    const lost = await signUp("Ctx-Lost");
    await env.AUTH_DB.prepare("DELETE FROM tenants WHERE org_id = ?1").bind(lost.personalOrgId).run();
    expect(await load(lost, lost.personalOrgId)).toBeNull();
  });

  it("knows an admin by any of their roles", () => {
    const admin = (role: string) => isAdmin({ ...ctx, role });
    expect(["admin", "member,admin", "owner"].map(admin)).toEqual([true, true, true]);
    expect(["member", "", "administrator"].map(admin)).toEqual([false, false, false]);
  });

  describe("envelope", () => {
    const context = async (person: Person, orgId: string) => (await load(person, orgId)) as TenantContext;

    it("carries the company and the person, but no role and no tier", async () => {
      const envelope = sealEnvelope(await context(bob, alice.personalOrgId), "req-1");
      expect(envelope).toEqual({ orgId: alice.personalOrgId, userId: bob.userId, requestId: "req-1" });
      expect(await openEnvelope(env.AUTH_DB, JSON.parse(JSON.stringify(envelope)))).toMatchObject({ role: "member", tier: "shared" });
    });

    it("gives the rights of now, not of when the work was queued", async () => {
      const carol = await signUp("Ctx-Carol");
      await addMember(alice.personalOrgId, carol.userId, "admin");
      const envelope = sealEnvelope(await context(carol, alice.personalOrgId));
      const where = "WHERE userId = ?1 AND organizationId = ?2";
      await env.AUTH_DB.prepare(`UPDATE member SET role = 'member' ${where}`).bind(carol.userId, alice.personalOrgId).run();
      expect((await openEnvelope(env.AUTH_DB, envelope))?.role).toBe("member");
      await env.AUTH_DB.prepare(`DELETE FROM member ${where}`).bind(carol.userId, alice.personalOrgId).run();
      expect(await openEnvelope(env.AUTH_DB, envelope)).toBeNull();
    });

    it("is refused when it names a company the person isn't in", async () => {
      expect(await openEnvelope(env.AUTH_DB, { orgId: bob.personalOrgId, userId: alice.userId, requestId: "r" })).toBeNull();
    });
  });

  it("keeps the tier and the database in step, and gives a dedicated database to one company only", async () => {
    const run = (sql: string) => env.AUTH_DB.prepare(sql).bind(alice.personalOrgId).run();
    await expect(run("UPDATE tenants SET tier = 'enterprise' WHERE org_id = ?1")).rejects.toThrow("CHECK");
    await expect(run(`UPDATE tenants SET "database" = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = ?1`)).rejects.toThrow("CHECK");
    await makeEnterprise(alice.personalOrgId);
    expect(await load(alice, alice.personalOrgId)).toMatchObject({ tier: "enterprise", database: "HYPERDRIVE_ENTERPRISE" });
    await expect(makeEnterprise(bob.personalOrgId)).rejects.toThrow("UNIQUE");
  });
});

describe("learn-mcp-step-08 router", () => {
  it("sends each company to its own database, and an unknown name nowhere", () => {
    expect(databaseFor({ database: "HYPERDRIVE" }).name).toBe("HYPERDRIVE");
    expect(databaseFor({ database: "HYPERDRIVE_ENTERPRISE" }).name).toBe("HYPERDRIVE_ENTERPRISE");
    for (const name of ["", "hyperdrive", "AUTH_DB", "BETTER_AUTH_SECRET", "__proto__"]) expect(() => databaseFor({ database: name }), name).toThrow();
  });

  it("is the only code that knows which tier or database a company has", () => {
    // Comments may talk about databases; only code counts.
    const files = Object.fromEntries(Object.entries(SOURCE).map(([path, code]) => [path.split("/").pop() as string, code.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")]));
    expect(Object.keys(files).length).toBeGreaterThan(10);
    const using = (pattern: RegExp) => Object.keys(files).filter((name) => pattern.test(files[name] as string)).sort();
    expect(using(/env\.HYPERDRIVE/), "opens a database binding").toEqual(["router.ts"]);
    expect(using(/\.tier\b/).filter((f) => f !== "tenant.ts"), "reads the tier").toEqual([]);
    expect(using(/\b(ctx|tenant|caller)\.database\b/).filter((f) => f !== "router.ts"), "reads the database name").toEqual([]);
    expect(using(/from "pg"/), "opens a database connection").toEqual(["db.ts"]);
    expect(using(/app\.tenant_id/), "sets the company").toEqual(["db.ts"]);
  });
});
