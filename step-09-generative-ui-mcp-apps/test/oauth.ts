import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

// Drives the real OAuth flow through the Worker's own fetch handler, the way an
// AI app and a browser would: register a client, sign a person up, open the
// authorize URL, pick a company, consent, swap the code for a token.

export const BASE = "http://localhost";
export const RESOURCE = `${BASE}/mcp`;
// A native app's loopback callback: the only plain-http redirect Better Auth accepts.
const REDIRECT = "http://127.0.0.1:33418/callback";

/** A minimal cookie jar: Better Auth's session cookie, sent back like a browser would. */
class Jar {
  private cookies = new Map<string, string>();
  take(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair?.indexOf("=") ?? -1;
      if (!pair || eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

export async function send(path: string, init: RequestInit & { jar?: Jar } = {}): Promise<Response> {
  const worker = exports.default;
  if (!worker) throw new Error("The Worker has no default export.");
  const headers = new Headers(init.headers);
  // A real browser or client always sends Host (and Origin on a POST from a page).
  headers.set("Host", "localhost");
  if (init.method === "POST" && !headers.has("Origin")) headers.set("Origin", BASE);
  if (init.jar) headers.set("Cookie", init.jar.header());
  const response = await worker.fetch(path.startsWith("http") ? path : `${BASE}${path}`, { ...init, headers, redirect: "manual" });
  init.jar?.take(response);
  return response;
}

async function postJson(path: string, body: unknown, jar: Jar) {
  const response = await send(path, {
    method: "POST",
    jar,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { response, data };
}

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...array)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Register a public client by Dynamic Client Registration, the fallback the spec still allows. */
export async function registerClient(name = "vitest app"): Promise<string> {
  const response = await send("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      application_type: "native",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  const data = (await response.json()) as { client_id?: string };
  expect(response.status, JSON.stringify(data)).toBeLessThan(300);
  expect(data.client_id).toBeTruthy();
  return data.client_id as string;
}

export type Person = { email: string; userId: string; personalOrgId: string; jar: Jar };

/** Create an account (which also creates the person's personal company, with them as admin). */
export async function signUp(name: string): Promise<Person> {
  const jar = new Jar();
  const email = `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { response, data } = await postJson("/api/auth/sign-up/email", { email, password: "correct-horse-battery", name }, jar);
  expect(response.status, JSON.stringify(data)).toBe(200);
  const userId = (data.user as { id: string }).id;
  const row = await env.AUTH_DB.prepare("SELECT organizationId, role FROM member WHERE userId = ?1").bind(userId).first<{ organizationId: string; role: string }>();
  expect(row?.role).toBe("admin");
  return { email, userId, personalOrgId: row?.organizationId as string, jar };
}

/** Add an existing person to a company with a role, the way an admin's invitation would. */
export async function addMember(orgId: string, userId: string, role: "member" | "admin") {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

/**
 * Run the authorization-code flow with PKCE for a signed-up person and the
 * company they pick, and return the access token. Every step must succeed.
 */
export async function connect(person: Person, orgId: string, clientId?: string): Promise<string> {
  return (await connectFull(person, orgId, clientId)).access_token;
}

/** The same flow, returning the refresh token and client too. */
export async function connectFull(person: Person, orgId: string, clientId?: string) {
  const client = clientId ?? (await registerClient());
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const authorize = new URL(`${BASE}/api/auth/oauth2/authorize`);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: client,
    redirect_uri: REDIRECT,
    scope: "openid profile email offline_access",
    state: "s-" + crypto.randomUUID(),
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  })) {
    authorize.searchParams.set(k, v);
  }

  // 1. The browser opens the authorize URL. Signed in already, so it goes to the company picker.
  let step = await send(authorize.href, { jar: person.jar, headers: { Accept: "text/html" } });
  expect(step.status, await step.clone().text()).toBe(302);
  let next = new URL(step.headers.get("location") as string, BASE);
  expect(next.pathname).toBe("/select-company");

  // 2. Pick the company, then continue the flow.
  const picked = await postJson("/api/auth/organization/set-active", { organizationId: orgId }, person.jar);
  expect(picked.response.status, JSON.stringify(picked.data)).toBe(200);
  const cont = await postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) }, person.jar);
  expect(cont.response.status, JSON.stringify(cont.data)).toBe(200);
  next = new URL(cont.data.url as string, BASE);

  // 3. First time with this app and company: the consent page. Allow.
  if (next.pathname === "/consent") {
    const consent = await postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) }, person.jar);
    expect(consent.response.status, JSON.stringify(consent.data)).toBe(200);
    next = new URL(consent.data.url as string, BASE);
  }
  expect(next.href.startsWith(REDIRECT), next.href).toBe(true);
  const code = next.searchParams.get("code");
  expect(code).toBeTruthy();

  // 4. The AI app swaps the code for tokens, naming this MCP server as the resource.
  const token = await send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code as string,
      redirect_uri: REDIRECT,
      client_id: client,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });
  const tokens = (await token.json()) as { access_token?: string; refresh_token?: string };
  expect(token.status, JSON.stringify(tokens)).toBe(200);
  expect(tokens.access_token).toBeTruthy();
  expect(tokens.refresh_token).toBeTruthy();
  return { access_token: tokens.access_token as string, refresh_token: tokens.refresh_token as string, client };
}

/** Swap a refresh token for new tokens, the way an AI app does when its access token expires. */
export async function refresh(refreshToken: string, client: string) {
  const response = await send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: client, resource: RESOURCE }),
  });
  return { status: response.status, body: (await response.json()) as { access_token?: string; refresh_token?: string; error?: string } };
}

/** Decode a JWT's payload (no checking: tests only read what the server wrote). */
export function claimsOf(token: string): Record<string, unknown> {
  const part = token.split(".")[1] ?? "";
  return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
}

/** What an operator does after checking an address: scripts/tenant.ts verify-email. */
export async function verifyEmail(person: Person) {
  await env.AUTH_DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?1').bind(person.userId).run();
}

/** What scripts/tenant.ts enterprise does: give a company its own database. */
export async function makeEnterprise(orgId: string) {
  await env.AUTH_DB.prepare(`UPDATE tenants SET tier = 'enterprise', "database" = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = ?1`).bind(orgId).run();
}

/** A POST from one of the server's own pages, with the person's browser session. */
export const fromPage = async (person: Person, path: string, body: unknown) => (await postJson(path, body, person.jar)).response;
