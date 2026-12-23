// The tenant module: who is calling, for which company, with which role, and
// where that company's data lives. Worked out once per request and handed to
// every tool and resource, so no handler looks any of it up in its own way.
//
// The company comes only from the verified token. The person picked it when they
// connected, and one token speaks for one company for its whole life. Nothing the
// model or the client sends as input is ever used here.

import { z } from "zod";

export type Tier = "shared" | "enterprise";

/** One request's tenant context. */
export type TenantContext = Readonly<{
  orgId: string;
  userId: string;
  /** The person's role in this company, as it is right now. Says what they may do. */
  role: string;
  tier: Tier;
  /** The name of the Hyperdrive binding for this company's database. Only src/router.ts reads it. */
  database: string;
}>;

const ADMIN_ROLES = new Set(["admin", "owner"]);
// Better Auth stores more than one role as "admin,member".
export const isAdmin = (ctx: { readonly role: string }) => ctx.role.split(",").some((role) => ADMIN_ROLES.has(role.trim()));

/**
 * The context for a person in a company, read from the database now. Null if they
 * are not (or no longer) a member, if the company is closed, or if it isn't in
 * the tenants table: all three are refused in the same way.
 */
export async function loadTenant(db: D1Database, userId: string, orgId: string): Promise<TenantContext | null> {
  const row = await db
    .prepare(
      `SELECT m.role AS role, t.tier AS tier, t.database AS database
       FROM member AS m JOIN tenants AS t ON t.org_id = m.organizationId
       WHERE m.userId = ?1 AND m.organizationId = ?2 AND t.status = 'active' LIMIT 1`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: Tier; database: string }>();
  return row ? Object.freeze({ orgId, userId, ...row }) : null;
}

/**
 * Turn a verified access token's claims into a tenant context. The person is the
 * token's subject and the company is its "tenant" claim, both set by the sign-in
 * server. Membership and role are read again on every request, so removing or
 * demoting someone takes effect on their next call, not when the token runs out.
 */
export async function resolveTenant(db: D1Database, claims: Record<string, unknown>): Promise<TenantContext | null> {
  const userId = claims.sub;
  const orgId = claims.tenant;
  if (typeof userId !== "string" || userId === "" || typeof orgId !== "string" || orgId === "") return null;
  return loadTenant(db, userId, orgId);
}

// ---------------------------------------------------------------------------
// Names that carry the company
// ---------------------------------------------------------------------------

// Encoding each part keeps ":" for the separators only. Otherwise ("a:b") and
// ("a", "b") would give the same key.
const part = (value: string) => {
  if (value === "") throw new Error("A tenant-scoped name can't have an empty part.");
  return encodeURIComponent(value);
};

/** A Workers KV key (or cache key) that starts with the company: org:<orgId>:settings. */
export function tenantKey(ctx: { readonly orgId: string }, ...parts: [string, ...string[]]): string {
  return ["org", ctx.orgId, ...parts].map(part).join(":");
}

/** A Durable Object name: one per person in a company, or one for the whole company. */
export function tenantObjectName(ctx: { readonly orgId: string; readonly userId: string }, scope: "user" | "company" = "user"): string {
  return scope === "company" ? `org:${part(ctx.orgId)}` : `org:${part(ctx.orgId)}:user:${part(ctx.userId)}`;
}

// ---------------------------------------------------------------------------
// The envelope: how background work carries the company
// ---------------------------------------------------------------------------

/**
 * Travels with every queue message, Workflow run, task and event (steps 12 on).
 * It has no role and no tier on purpose: work can start long after the request,
 * so whoever handles it must look those up again.
 */
export type TenantEnvelope = Readonly<{ orgId: string; userId: string; requestId: string }>;

const Envelope = z.strictObject({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) });

export function sealEnvelope(ctx: TenantContext, requestId: string = crypto.randomUUID()): TenantEnvelope {
  return Object.freeze({ orgId: ctx.orgId, userId: ctx.userId, requestId });
}

/** Check an envelope and load the person's rights as they are now. Null means: stop, they may no longer do this. */
export async function openEnvelope(db: D1Database, envelope: unknown): Promise<TenantContext | null> {
  const parsed = Envelope.safeParse(envelope);
  return parsed.success ? loadTenant(db, parsed.data.userId, parsed.data.orgId) : null;
}
