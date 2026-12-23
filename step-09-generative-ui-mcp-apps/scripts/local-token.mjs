// Get an access token from the LOCAL dev server (`npm run dev`) the way an AI app
// would: register a client, sign a test person in (or up), pick their first
// company, allow access, and swap the code for a token. Use it to try /mcp with
// the MCP Inspector CLI, which can send a header but can't run a browser sign-in:
//
//   node scripts/local-token.mjs you@example.com "a long test password"
//   npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http \
//     --header "Authorization: Bearer <token>" --method tools/list
//
// Local only: it refuses any address that isn't localhost. Use a made-up email:
// the account lives only in the local D1 database under .cloudflare/.

const base = process.env.BASE_URL ?? "http://localhost:8787";
const [email, password, name = "Local tester"] = process.argv.slice(2);
if (!email || !password) {
  console.error('Usage: node scripts/local-token.mjs <email> "<password, 10+ characters>" [name]');
  process.exit(2);
}
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) {
  console.error("This script is for the local dev server only.");
  process.exit(2);
}

const redirect = "http://127.0.0.1:33418/callback";
const cookies = new Map();
const cookieHeader = () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
async function send(path, init = {}) {
  const headers = new Headers(init.headers);
  headers.set("Origin", base);
  if (cookies.size) headers.set("Cookie", cookieHeader());
  const response = await fetch(new URL(path, base), { ...init, headers, redirect: "manual" });
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  return response;
}
async function postJson(path, body) {
  const response = await send(path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${JSON.stringify(data)}`);
  return data;
}
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

// 1. Register a public client (Dynamic Client Registration, the spec's fallback).
const client = await postJson("/api/auth/oauth2/register", {
  client_name: "local-token script",
  redirect_uris: [redirect],
  token_endpoint_auth_method: "none",
  application_type: "native",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
});

// 2. Sign in, or create the account on first use.
try {
  await postJson("/api/auth/sign-in/email", { email, password });
} catch {
  await postJson("/api/auth/sign-up/email", { email, password, name });
}

// 3. Authorize with PKCE, pick the first company, allow.
const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
const resource = new URL("/mcp", base).href;
const authorize = new URL("/api/auth/oauth2/authorize", base);
Object.entries({
  response_type: "code",
  client_id: client.client_id,
  redirect_uri: redirect,
  scope: "openid profile email offline_access",
  state: crypto.randomUUID(),
  code_challenge: challenge,
  code_challenge_method: "S256",
  resource,
}).forEach(([k, v]) => authorize.searchParams.set(k, v));

// A browser gets a 302; a script gets the same next address as JSON.
const first = await send(authorize.href, { headers: { accept: "text/html" } });
const firstUrl = first.headers.get("location") ?? (await first.json().catch(() => ({}))).url;
if (!firstUrl) throw new Error(`authorize: HTTP ${first.status}`);
let next = new URL(firstUrl, base);
if (next.pathname === "/select-company") {
  const page = await (await send(next.pathname + next.search)).text();
  const orgId = /name="org" value="([^"]+)"/.exec(page)?.[1];
  if (!orgId) throw new Error("No company to pick.");
  await postJson("/api/auth/organization/set-active", { organizationId: orgId });
  next = new URL((await postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) })).url, base);
}
if (next.pathname === "/consent") {
  next = new URL((await postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) })).url, base);
}
const code = next.searchParams.get("code");
if (!code) throw new Error(`No code came back: ${next.href}`);

// 4. Swap the code for a token bound to this server's /mcp address.
const tokenResponse = await send("/api/auth/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: client.client_id, code_verifier: verifier, resource }),
});
const tokens = await tokenResponse.json();
if (!tokens.access_token) throw new Error(`Token swap failed: ${JSON.stringify(tokens)}`);
// The company this token is for (its "tenant" claim), on stderr so the token alone goes to stdout.
const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString());
console.error(`Company id (tenant): ${claims.tenant}`);
console.log(tokens.access_token);
