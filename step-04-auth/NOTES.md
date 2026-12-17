# Step 04: Authorization with Better Auth and D1

**Live MCP URL:** https://learn-mcp-step-04.farhankhanawan.workers.dev/mcp

**Project defence video:** _(link to be added)_

## What I built

The step 03 notes server, copied as a new Worker (`learn-mcp-step-04`) with its own KV namespace (`learn-mcp-step-04-notes`), now behind sign-in. Earlier steps keep working while they are graded.

- **Sign-in server in the same Worker.** Better Auth 1.7.30 runs inside the Worker, with its records in a new D1 database (`learn-mcp-step-04-auth`): people, sessions, companies, memberships, AI-app clients, consents, refresh tokens and signing keys. D1 holds sign-in data only; notes stay in Workers KV. Plugins: email and password, `jwt()` (Ed25519 signing keys, public keys at `/api/auth/jwks`), `organization()`, `mcp()` from `@better-auth/mcp` (the OAuth 2.1 server for MCP) and `cimd()` from `@better-auth/cimd` (Client ID Metadata Documents). No separate `oauthProvider()`.
- **Discovery.** `/mcp` without a valid token answers 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`. That document names the sign-in server (`/api/auth`), whose metadata (`/.well-known/oauth-authorization-server/api/auth`) lists PKCE (S256), `client_id_metadata_document_supported: true` and, as the fallback the spec still allows, a registration endpoint (public clients only, PKCE required). Only the `authorization_code` and `refresh_token` grants are on.
- **Companies and roles.** A first sign-up creates a personal company with the person as `admin`. After signing in, a company picker (`/select-company`) lists only the person's own memberships; the pick is saved on the consent and written into every access token as the `tenant` claim. The token is issued for `https://learn-mcp-step-04.farhankhanawan.workers.dev/mcp` only (audience check).
- **The caller in every tool.** On each `/mcp` request the token's signature, issuer, audience and expiry are checked (`requireMcpAuth`), then the person's role in the token's company is looked up again in the `member` table. The result (`userId`, `orgId`, `role`) reaches the tools through the request's `authInfo`. No tool, resource or prompt takes a company or user ID as input. Removing someone, or changing their role, takes effect on their next call; a removed person's refresh is also refused.
- **Notes per person.** Every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, built in one function, and lists use that prefix only. Another person's note gets the same "not found" answer as a missing one, through the tools and through `note://{id}`.
- **New admin-only tool, `list_company_members`.** Names, emails and roles of the caller's company. The role check runs in the handler on every call; a member gets `Forbidden (403): only a company admin can list the members...`.
- **Change notices switched off.** Step 03's `handler.notify.resourcesChanged()` broadcasts to every listener on a Worker copy, whoever they are, so with sign-in it would signal one person's saves to other people and companies. Step 04 sends none; clients re-read `resources/list` (not cacheable). A per-person channel needs shared state (step 11).
- **Client ID Metadata Document fetcher** (`src/cimd-fetch.ts`): https only, no private or loopback hosts, no credentials in the URL, redirects (301, 302, 303, 307, 308) handed back unfollowed so Better Auth refuses them, 304 Not Modified passed through for revalidation, 5-second timeout, 16 KB size limit.

## How to run it locally

```bash
npm install
cp .dev.vars.example .dev.vars        # then put a real random secret in .dev.vars
npm run db:migrate:local
npm run dev
node scripts/local-token.mjs you@example.com "a long test password"
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http \
  --header "Authorization: Bearer <token>" --method tools/list --strict
```

`scripts/local-token.mjs` runs the same sign-in an AI app runs (register, sign in or up, pick the first company, allow, swap the code) against the local server only.

## Checks

- `npm run typecheck`: clean.
- `npm test`: 42 tests pass, three runs in a row. Besides the step 03 tests (now as a signed-in person): the 401 and its `WWW-Authenticate` header, a made-up and a tampered token refused, both discovery documents, token claims (`aud`, `sub`, `tenant`), joining another person's company refused, the KV key shape, another company's person can't read, list, delete or attach a note, a second person in the same company can't see it either, a company or user ID slipped into tool arguments is ignored, admin vs member on `list_company_members`, a demotion and a removal taking effect on the next call, a refresh working and then refused after removal, and the metadata fetcher's rules (each redirect code, 304, private hosts, size).
- MCP Inspector CLI on `npm run dev` with a token from `scripts/local-token.mjs`: `tools/list --strict` clean (5 tools), `create_note`, `list_company_members`, `resources/list`; without a token: `missing authorization header`.
- The sign-in pages clicked through in a browser against `npm run dev`: create account, company picker, consent, back to the app's callback with a code.

## Known limits (for step 16)

- No email verification: anyone can sign up with any email address. Fine for this demo, not for a client.
- Open registration of AI-app clients (the spec's fallback) means anyone can add client rows to D1.
- No rate limit on password sign-in yet (Better Auth's limiter would need to store IP addresses, which this server doesn't keep).
- A Worker can't pin the address it connects to, so the metadata fetcher checks the host name only; a Worker has no private network behind it to reach.

## Connected clients

Checked in Workers Observability (`mcp-method` and `mcp-name` headers) and in the sign-in database.

| Client | How it identified itself | Sign-in | Tools called on step 04 |
| --- | --- | --- | --- |
| claude.ai | Client ID Metadata Document (`https://claude.ai/oauth/mcp-oauth-client-metadata`), no registration call | new account, company picker, consent, token | `create_note`, `list_notes`, `list_company_members`; also `tools/list`, `resources/list`, `prompts/list` |
| ChatGPT | Client ID Metadata Document (`https://chatgpt.com/oauth/client.json`), no registration call | same account, company picker, consent, token | `list_notes` (returned the note saved from Claude) |

One thing went wrong first: with the step 03 connector still added, ChatGPT sent "List my notes" to step 03's `list_notes` (old shared test notes, no sign-in). Both servers offer a tool with the same name, and ChatGPT picked the older one. After I removed the step 03 connector, the same question went to step 04. Lesson: with two connectors that offer the same tool names, the model may call either, so a client should have only one copy of a server switched on.

## Reflection

- What I learned: signing in proves who you are, but the server must still check what you may do on every call. The company comes from the signed token and the role is read again from the database, so a person who is removed loses access on their next call.
- What was hard and how I got past it: ChatGPT kept answering "List my notes" from the step 03 server, because both servers had a tool with the same name. The server logs showed which one was called; I removed the step 03 connector and the same question then reached step 04.
- What I will learn next on my own: how to make sign-in safer with email verification and rate limits, which this step leaves open for step 16 (Better Auth docs).
