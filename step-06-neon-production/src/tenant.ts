// Who is calling, worked out once per request from the verified token and the
// membership table, never from anything the model or the client sends as input.

/** The caller of one MCP request: the person, the company they connected for, and their role there now. */
export type Caller = Readonly<{
  userId: string;
  orgId: string;
  role: string;
}>;

/** The person's membership row in one company, or null if they are not (or no longer) a member. */
export async function findMembership(db: D1Database, userId: string, orgId: string): Promise<{ role: string } | null> {
  return db
    .prepare("SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2 LIMIT 1")
    .bind(userId, orgId)
    .first<{ role: string }>();
}

/**
 * Turn a verified access token's claims into a Caller. The person is the token's
 * subject and the company is its "tenant" claim, both set by the sign-in server.
 * The role is looked up again on every request, so removing or demoting someone
 * takes effect on their very next call, not when their token expires.
 */
export async function resolveCaller(db: D1Database, claims: Record<string, unknown>): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims.tenant;
  if (typeof userId !== "string" || userId === "" || typeof orgId !== "string" || orgId === "") return null;
  const membership = await findMembership(db, userId, orgId);
  if (membership === null) return null;
  return Object.freeze({ userId, orgId, role: membership.role });
}

/** A company's members, for list_company_members. Only names, emails and roles: nothing about sessions or passwords. */
export async function listMembers(db: D1Database, orgId: string) {
  const { results } = await db
    .prepare(
      `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
       FROM member m JOIN "user" u ON u.id = m.userId
       WHERE m.organizationId = ?1
       ORDER BY m.createdAt`,
    )
    .bind(orgId)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
  return results.map((r) => ({ ...r, joinedAt: toIso(r.joinedAt) }));
}

/** The name of the caller's company, to show in tool answers. */
export async function companyName(db: D1Database, orgId: string): Promise<string | null> {
  const row = await db.prepare("SELECT name FROM organization WHERE id = ?1").bind(orgId).first<{ name: string }>();
  return row?.name ?? null;
}

// Better Auth stores dates in D1 as text or as milliseconds, depending on the column.
function toIso(value: string | number): string {
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}
