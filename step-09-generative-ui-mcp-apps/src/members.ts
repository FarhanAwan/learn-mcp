// The people of a company: who is in it, inviting someone and removing someone.
//
// Better Auth's own invite and remove endpoints expect a signed-in browser
// session. These tools are called with the AI app's access token, so they write
// through Better Auth's database adapter instead, always for ctx.orgId, and the
// tool checks the caller's admin role first (src/company-tools.ts). The invitee
// accepts through Better Auth's own endpoint, on the signed-in page /invitations.

import type { Auth } from "./auth";
import { InvalidRequest } from "./orders";
import type { TenantContext } from "./tenant";

export const INVITATION_DAYS = 2;
const MAX_PENDING = 50;

type InvitationRow = { id: string; email: string; role: string | null; status: string; expiresAt: Date | string };
type UserRow = { id: string; name: string; email: string };
type MemberRow = { id: string; userId: string; organizationId: string; role: string };

const is = (field: string, value: string) => ({ field, value });

async function memberByEmail(auth: Auth, orgId: string, email: string) {
  const { adapter } = await auth.$context;
  const user = await adapter.findOne<UserRow>({ model: "user", where: [is("email", email)] });
  if (!user) return null;
  const member = await adapter.findOne<MemberRow>({ model: "member", where: [is("organizationId", orgId), is("userId", user.id)] });
  return member ? { user, member } : null;
}

/**
 * Invite an email address to the caller's company. The answer is the same whether
 * or not that address has an account here: who uses this server is not for a
 * company's admin to find out.
 */
export async function inviteMember(auth: Auth, ctx: TenantContext, emailInput: string, role: "member" | "admin") {
  const email = emailInput.toLowerCase();
  const existing = await memberByEmail(auth, ctx.orgId, email);
  if (existing) throw new InvalidRequest(`${email} is already in your company, as ${existing.member.role}. Nothing was changed.`);

  const { adapter } = await auth.$context;
  const pending = (await adapter.findMany<InvitationRow>({ model: "invitation", where: [is("organizationId", ctx.orgId), is("status", "pending")], limit: 500 })).filter(
    (i) => new Date(i.expiresAt) > new Date(),
  );
  const same = pending.filter((i) => i.email === email);
  const open = same.find((i) => i.role === role);
  if (open) return { email, role, expiresAt: new Date(open.expiresAt).toISOString(), alreadyInvited: true };
  // Invited before with another role: the new invitation replaces the old one.
  for (const old of same) await adapter.update({ model: "invitation", where: [is("id", old.id), is("organizationId", ctx.orgId)], update: { status: "canceled" } });
  if (pending.length - same.length >= MAX_PENDING) throw new InvalidRequest(`Your company already has ${MAX_PENDING} open invitations. Wait until some are accepted or run out.`);

  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
  await adapter.create({
    model: "invitation",
    data: { organizationId: ctx.orgId, email, role, status: "pending", expiresAt, createdAt: new Date(), inviterId: ctx.userId },
  });
  return { email, role, expiresAt: expiresAt.toISOString(), alreadyInvited: false };
}

/**
 * Remove someone from the caller's company. Their access stops on their next call,
 * because every request reads the membership again (src/tenant.ts). The clean-up
 * comes first: if it fails, the person is still a member and the call can be repeated.
 */
export async function removeMember(auth: Auth, ctx: TenantContext, emailInput: string) {
  const email = emailInput.toLowerCase();
  const found = await memberByEmail(auth, ctx.orgId, email);
  // The same words for "no such account" and "in another company".
  if (!found) throw new InvalidRequest(`Nobody with the email ${email} is in your company. Check it with list_company_members.`);
  // The caller is an admin and can't remove themselves, so a company always keeps one.
  if (found.user.id === ctx.userId) throw new InvalidRequest("You can't remove yourself. Ask another admin of your company to do it.");

  const { adapter } = await auth.$context;
  // Without this, the old refresh tokens would work again if the person were ever invited back.
  const theirs = [is("userId", found.user.id), is("referenceId", ctx.orgId)];
  for (const model of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) await adapter.deleteMany({ model, where: theirs });
  // Invitations they sent end with them.
  await adapter.updateMany({
    model: "invitation",
    where: [is("organizationId", ctx.orgId), is("inviterId", found.user.id), is("status", "pending")],
    update: { status: "canceled" },
  });
  await adapter.deleteMany({ model: "member", where: [is("id", found.member.id), is("organizationId", ctx.orgId)] });
  return { email, name: found.user.name, role: found.member.role };
}

/** A company's members. Only names, emails and roles: nothing about sessions or passwords. */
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

/** The companies one person belongs to: for the picker when they connect, and for list_my_companies. Closed companies are left out. */
export async function listCompaniesOf(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `SELECT o.id AS id, o.name AS name, m.role AS role
       FROM member AS m JOIN organization AS o ON o.id = m.organizationId JOIN tenants AS t ON t.org_id = o.id
       WHERE m.userId = ?1 AND t.status = 'active' ORDER BY o.name, o.id`,
    )
    .bind(userId)
    .all<{ id: string; name: string; role: string }>();
  return results;
}

/** Open invitations for a verified email address, for the page where the person accepts them. */
export async function listInvitationsFor(db: D1Database, email: string) {
  const { results } = await db
    .prepare(
      `SELECT i.id AS id, o.name AS company, i.role AS role, i.expiresAt AS expiresAt
       FROM invitation AS i JOIN organization AS o ON o.id = i.organizationId JOIN tenants AS t ON t.org_id = o.id
       WHERE i.email = ?1 AND i.status = 'pending' AND t.status = 'active' ORDER BY i.createdAt`,
    )
    .bind(email.toLowerCase())
    .all<{ id: string; company: string; role: string | null; expiresAt: string | number }>();
  return results.filter((r) => new Date(r.expiresAt) > new Date()).map(({ id, company, role }) => ({ id, company, role: role ?? "member" }));
}

/** The name of a company, to show in tool answers. */
export async function companyName(db: D1Database, orgId: string): Promise<string | null> {
  const row = await db.prepare("SELECT name FROM organization WHERE id = ?1").bind(orgId).first<{ name: string }>();
  return row?.name ?? null;
}

// Better Auth stores dates in D1 as text or as milliseconds, depending on the column.
function toIso(value: string | number): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}
