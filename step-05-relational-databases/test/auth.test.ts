import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { call, post, text } from "./mcp";
import { addMember, claimsOf, connect, connectFull, refresh, RESOURCE, send, signUp, type Person } from "./oauth";

describe("learn-mcp-step-05 sign-in discovery", () => {
  it("answers /mcp without a token with a 401 that points at the protected-resource metadata", async () => {
    const response = await post("tools/list", {}, null);
    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"');
  });

  it("refuses a made-up token and a token whose signature was changed", async () => {
    expect((await post("tools/list", {}, "not-a-real-token")).status).toBe(401);
    const person = await signUp("Tamper");
    const token = await connect(person, person.personalOrgId);
    const [head, body, sig] = token.split(".");
    const flipped = `${head}.${body}.${sig?.startsWith("A") ? "B" : "A"}${sig?.slice(1)}`;
    expect((await post("tools/list", {}, flipped)).status).toBe(401);
    expect((await post("tools/list", {}, token)).status).toBe(200);
  });

  it("publishes protected-resource metadata naming this /mcp address and its sign-in server", async () => {
    const response = await send("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    const doc = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(doc.resource).toBe(RESOURCE);
    expect(doc.authorization_servers.length).toBeGreaterThan(0);
  });

  it("publishes authorization-server metadata with PKCE, Client ID Metadata Documents and the registration fallback", async () => {
    const prm = (await (await send("/.well-known/oauth-protected-resource/mcp")).json()) as { authorization_servers: string[] };
    const issuer = new URL(prm.authorization_servers[0] as string);
    const response = await send(`/.well-known/oauth-authorization-server${issuer.pathname === "/" ? "" : issuer.pathname}`);
    expect(response.status).toBe(200);
    const meta = (await response.json()) as Record<string, unknown>;
    expect(meta.issuer).toBe(issuer.href.replace(/\/$/, ""));
    expect(meta.code_challenge_methods_supported).toContain("S256");
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.registration_endpoint).toBeTruthy();
    // Only a person's sign-in and its refresh: no tokens without a person.
    expect(meta.grant_types_supported).not.toContain("client_credentials");
  });

  it("issues a token bound to this /mcp address, for the person and the company they picked", async () => {
    const person = await signUp("Claims");
    const claims = claimsOf(await connect(person, person.personalOrgId));
    expect(claims.aud === RESOURCE || (Array.isArray(claims.aud) && claims.aud.includes(RESOURCE))).toBe(true);
    expect(claims.sub).toBe(person.userId);
    expect(claims.tenant).toBe(person.personalOrgId);
  });

  it("won't let a person connect to a company they don't belong to", async () => {
    const alice = await signUp("Outsider-Alice");
    const bob = await signUp("Outsider-Bob");
    const response = await send("/api/auth/organization/set-active", {
      method: "POST",
      jar: bob.jar,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: alice.personalOrgId }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    // And the flow itself refuses to finish for that company.
    await expect(connect(bob, alice.personalOrgId)).rejects.toThrow();
  });
});

describe("learn-mcp-step-05 companies and roles", () => {
  let alice: Person;
  let bob: Person;
  let carol: Person;
  let aliceToken: string;
  let bobToken: string;
  let carolToken: string;

  beforeAll(async () => {
    // Alice and Bob each have their own personal company. Carol joins Alice's company as a member.
    alice = await signUp("Alice");
    bob = await signUp("Bob");
    carol = await signUp("Carol");
    await addMember(alice.personalOrgId, carol.userId, "member");
    [aliceToken, bobToken, carolToken] = await Promise.all([
      connect(alice, alice.personalOrgId),
      connect(bob, bob.personalOrgId),
      connect(carol, alice.personalOrgId),
    ]);
  });

  it("lets an admin list the company's members", async () => {
    const result = await call("list_company_members", {}, aliceToken);
    expect(result.isError).toBeFalsy();
    const members = (result.structuredContent as { members: { email: string; role: string }[] }).members;
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: alice.email, role: "admin" }),
        expect.objectContaining({ email: carol.email, role: "member" }),
      ]),
    );
    expect(members.some((m) => m.email === bob.email)).toBe(false);
  });

  it("refuses list_company_members to a member with a clear 403-style error", async () => {
    const result = await call("list_company_members", {}, carolToken);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("Forbidden (403)");
    expect(text(result)).toContain('"member"');
    expect(JSON.stringify(result)).not.toContain(alice.email);
  });

  it("applies a demotion on the very next call, without a new token", async () => {
    const dave = await signUp("Dave");
    await addMember(alice.personalOrgId, dave.userId, "admin");
    const daveToken = await connect(dave, alice.personalOrgId);
    expect((await call("list_company_members", {}, daveToken)).isError).toBeFalsy();

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(dave.userId, alice.personalOrgId).run();
    const after = await call("list_company_members", {}, daveToken);
    expect(after.isError).toBe(true);
  });

  it("shuts a removed member out on the very next call, without waiting for the token to expire", async () => {
    const erin = await signUp("Erin");
    await addMember(alice.personalOrgId, erin.userId, "member");
    const erinToken = await connect(erin, alice.personalOrgId);
    expect((await post("tools/list", {}, erinToken)).status).toBe(200);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(erin.userId, alice.personalOrgId).run();
    const response = await post("tools/list", {}, erinToken);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
  });

  it("refreshes a member's token, and refuses the refresh once they are removed", async () => {
    const frank = await signUp("Frank");
    await addMember(alice.personalOrgId, frank.userId, "member");
    const first = await connectFull(frank, alice.personalOrgId);

    const renewed = await refresh(first.refresh_token, first.client);
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    expect(claimsOf(renewed.body.access_token as string).tenant).toBe(alice.personalOrgId);
    // The old refresh token was replaced and can't be used again.
    expect((await refresh(first.refresh_token, first.client)).status).toBeGreaterThanOrEqual(400);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(frank.userId, alice.personalOrgId).run();
    const refused = await refresh(renewed.body.refresh_token as string, first.client);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.access_token).toBeUndefined();
  });
});
