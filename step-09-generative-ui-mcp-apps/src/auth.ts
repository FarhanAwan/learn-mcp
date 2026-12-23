import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataDocument } from "./cimd-fetch";
import { loadTenant } from "./tenant";

// The sign-in server for this MCP server. Better Auth runs inside the same
// Worker and keeps its records (people, sessions, companies, memberships,
// AI-app clients, signing keys) in the D1 database AUTH_DB, and nothing else.
// The sales data lives in Neon (src/db.ts).
//
// Build a new auth instance for every request, never once for the whole Worker:
// on Workers a cached instance can hang later requests (book field guide F3), and
// nothing in it may outlive the request anyway.

/** Where the MCP endpoint lives on this Worker. Tokens are issued for this address only. */
export const MCP_PATH = "/mcp";

/** The scopes an AI app may ask for. The tools check the person's role, not a scope (step 16 adds scopes per tool). */
const SCOPES = ["openid", "profile", "email", "offline_access"];

export type AuthEnv = {
  AUTH_DB: D1Database;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
};

export function mcpResource(env: AuthEnv): string {
  return new URL(MCP_PATH, env.BETTER_AUTH_URL).href;
}

type DatabaseOption = NonNullable<Parameters<typeof betterAuth>[0]>["database"];

/**
 * The auth instance. `database` is the D1 binding in the Worker; only
 * src/auth.cli.ts passes another one, so Better Auth's CLI can generate the schema.
 */
export function createAuth(env: AuthEnv, database: DatabaseOption = env.AUTH_DB) {
  // Fail closed: without a real secret, Better Auth would sign cookies and
  // encrypt its signing keys with something guessable.
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
    throw new Error("BETTER_AUTH_SECRET is missing or shorter than 32 characters.");
  }

  const resource = mcpResource(env);

  const auth = betterAuth({
    appName: "learn-mcp step 09 sales",
    // The issuer of every token, and where the sign-in pages live. One fixed
    // value per environment (a var, not the request's Host header), so nobody
    // can make the server name another issuer by sending a different Host.
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth's Kysely adapter recognises a D1 binding by itself.
    database,
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    advanced: {
      // Don't keep people's IP addresses in the session table: this server has no use for them.
      ipAddress: { disableIpTracking: true },
    },
    telemetry: { enabled: false },
    databaseHooks: {
      user: {
        create: {
          // A first sign-up gets a personal company, with the person as its admin,
          // so every user belongs to a company (a tenant) from the start.
          after: async (user) => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || "My"} company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },
    plugins: [
      // Makes the signing keys (Ed25519), signs every access token and publishes
      // the public halves at /api/auth/jwks, which the /mcp check reads in-process.
      jwt(),
      // Companies, members and roles. "admin" and "member" are the roles this
      // step uses; the creator of a company is an admin, not the default "owner".
      organization({
        creatorRole: "admin",
        // Companies come from a first sign-up only (the hook above), not from a call to this API.
        allowUserToCreateOrganization: false,
        // Accepting an invitation needs a signed-in person whose VERIFIED email is the
        // invited one. This server sends no email, so without this anybody could sign up
        // with an invited person's address and take their place (see TENANCY.md).
        requireEmailVerificationOnInvitation: true,
        organizationHooks: {
          // Every new company starts on the shared tier. If this fails, the company has
          // no row in tenants, and is refused instead of being guessed into a database.
          afterCreateOrganization: async ({ organization: company }) => {
            await env.AUTH_DB.prepare("INSERT INTO tenants (org_id) VALUES (?1)").bind(company.id).run();
          },
        },
      }),
      // The OAuth 2.1 sign-in server for MCP (built on Better Auth's OAuth
      // provider, so no separate oauthProvider()). It publishes the discovery
      // documents and binds every token's audience to this one /mcp address.
      mcp({
        resource,
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: SCOPES,
        // Only a person's sign-in (code + PKCE) and its refresh. No client_credentials:
        // a token with no person behind it has no company or role to check here.
        grantTypes: ["authorization_code", "refresh_token"],
        // Spec fallback for AI apps that don't use Client ID Metadata Documents yet.
        // Public clients only (no secret) and PKCE is still required.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // A refresh token is replaced on every use with no grace period, so a
        // stolen one stops working as soon as its owner uses theirs.
        refreshTokenReuseInterval: 0,
        // After sign-in, the person picks which company this connection is for.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            // Show the picker the first time. On the way back from it, go on only
            // if the session's active company really is one of the person's.
            if (!isContinuation) return true;
            const orgId = activeOrganizationId(session);
            return !(orgId && (await loadTenant(env.AUTH_DB, user.id, orgId)));
          },
          // The company picked becomes the consent's reference, which Better Auth
          // stores with the consent, the code and the refresh token.
          consentReferenceId: async ({ user, session }) => {
            const orgId = activeOrganizationId(session);
            if (!orgId || !(await loadTenant(env.AUTH_DB, user.id, orgId))) {
              throw new APIError("FORBIDDEN", { message: "Pick one of your companies before you connect." });
            }
            return orgId;
          },
        },
        // Runs for every access token: at the code swap and at every refresh. It
        // writes the company into the token as "tenant", and refuses a token for
        // a person who is no longer a member or whose company is closed, so their next refresh fails.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await loadTenant(env.AUTH_DB, user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "You are not a member of that company any more." });
          }
          return { tenant: referenceId };
        },
      }),
      // Client ID Metadata Documents, the 2026-07-28 spec's preferred way for an
      // AI app to say who it is: its client_id is a URL to its own description.
      cimd({ fetchClientMetadataResource: fetchClientMetadataDocument, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

function activeOrganizationId(session: Record<string, unknown>): string | undefined {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
