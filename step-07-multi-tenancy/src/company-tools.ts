// The tools about the company itself: its settings, its people, and the other
// companies the person belongs to. Plus one resource, company://settings.
//
// Like every other tool they close over the request's tenant context. None of
// them takes a company or user ID, and none of them can switch to another company.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createAuth } from "./auth";
import { companyName, INVITATION_DAYS, inviteMember, listCompaniesOf, listMembers, removeMember } from "./members";
import { companySettings, type LoadedSettings, SettingsFields, updateCompanySettings } from "./settings";
import { isAdmin, type TenantContext } from "./tenant";
import { logged, requireAdmin, runTool } from "./tool-result";

const SettingsOutput = z.object({
  company: z.string(),
  ...SettingsFields,
  source: z.enum(["saved", "defaults"]).describe("saved: the company chose these. defaults: it hasn't saved its own yet."),
});
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const settingsText = (company: string, s: LoadedSettings) =>
  [
    `Settings of ${company}${s.source === "defaults" ? " (the server's defaults: the company hasn't saved its own yet)" : ""}:`,
    `- currency: ${s.currency}`,
    `- financial year starts in: ${MONTHS[s.fiscalYearStartMonth - 1]}`,
    `- an order is large above: ${s.currency} ${s.salesThreshold}`,
  ].join("\n");

const Email = z.string().trim().max(254).pipe(z.email("Use a full email address, for example sana@example.com."));

export function registerCompanyTools(server: McpServer, tenant: TenantContext, app: string) {
  const name = async () => (await companyName(env.AUTH_DB, tenant.orgId)) ?? "your company";

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in person belongs to, with their role in each, and say which one this connection is for. " +
        "Use this when the user asks which company they are working in, or wants to see another company's data. " +
        "This connection speaks for one company only and no tool can change that: to work in another company, the user disconnects this connector and connects it again, and picks the other company.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
        toSwitch: z.string(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      runTool("list_my_companies", tenant, app, async () => {
        const companies = (await listCompaniesOf(env.AUTH_DB, tenant.userId)).map((c) => ({ name: c.name, role: c.role, current: c.id === tenant.orgId }));
        const toSwitch = "To work in another company, disconnect this connector in the AI app, connect it again and pick that company. No tool can switch.";
        const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? ": this connection" : ""}`);
        return { content: [{ type: "text" as const, text: `You belong to ${companies.length} company(ies):\n${lines.join("\n")}\n${toSwitch}` }], structuredContent: { companies, toSwitch } };
      }),
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show your company's settings: its currency, the month its financial year starts, and the amount above which an order counts as large. " +
        "Use this when the user asks how the company is set up, or before changing a setting. Every member may read them.",
      inputSchema: z.strictObject({}),
      outputSchema: SettingsOutput,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      runTool("get_company_settings", tenant, app, async (note) => {
        const [company, settings] = await Promise.all([name(), companySettings(tenant, note)]);
        return { content: [{ type: "text" as const, text: settingsText(company, settings) }], structuredContent: { company, ...settings } };
      }),
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change one or more of your company's settings. Only a company admin may do this; for anyone else it returns a 403 error. " +
        "Pass only the settings to change: the others stay as they are. It applies to everyone in the company, so tell the user the old and the new value and get their yes first. " +
        "The currency is a label: changing it does not convert any amount, so warn the user about that.",
      inputSchema: z.strictObject({
        currency: SettingsFields.currency.optional(),
        fiscalYearStartMonth: SettingsFields.fiscalYearStartMonth.optional(),
        salesThreshold: SettingsFields.salesThreshold.optional(),
      }),
      outputSchema: SettingsOutput,
      // It overwrites the old value (destructive), and the same call twice changes nothing more (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (change) =>
      runTool("update_company_settings", tenant, app, async (note) => {
        requireAdmin(tenant, "change the company's settings");
        const nothing = Object.values(change).every((v) => v === undefined);
        const [company, settings] = await Promise.all([name(), nothing ? companySettings(tenant, note) : updateCompanySettings(tenant, change, note)]);
        const text = `${nothing ? "No setting was given, so nothing changed." : "Saved."} ${settingsText(company, settings)}`;
        return { content: [{ type: "text" as const, text }], structuredContent: { company, ...settings } };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the company you connected for, with each person's name, email and role (admin or member). " +
        "Only company admins may use it; for anyone else it returns an error saying so. " +
        "Use this when an admin asks who is in their company or team.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        company: z.string(),
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string(), joinedAt: z.string() })),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      runTool("list_company_members", tenant, app, async () => {
        requireAdmin(tenant, "list the members");
        const [company, members] = await Promise.all([name(), listMembers(env.AUTH_DB, tenant.orgId)]);
        const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
        return { content: [{ type: "text" as const, text: `${members.length} member(s) of ${company}:\n${lines.join("\n")}` }], structuredContent: { company, members } };
      }),
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to the company",
      description:
        "Invite a person to your company by email, as a member or an admin. Only a company admin may do this; for anyone else it returns a 403 error. " +
        "Confirm the email and the role with the user first: the person will see the company's sales data. " +
        `No email is sent: tell the user to pass on the address in acceptAt. The person signs in there with that same email and accepts within ${INVITATION_DAYS} days. ` +
        "Their email must be verified by the server's operator before they can accept.",
      inputSchema: z.strictObject({
        email: Email.describe("The person's email address."),
        role: z.enum(["member", "admin"]).default("member").describe("member: sees and records sales. admin: also changes settings and manages people. Default member."),
      }),
      outputSchema: z.object({ email: z.string(), role: z.string(), expiresAt: z.string(), alreadyInvited: z.boolean(), acceptAt: z.string() }),
      // Adds an invitation. Asking again for the same person and role changes nothing.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, role }) =>
      runTool("invite_member", tenant, app, async () => {
        requireAdmin(tenant, "invite people");
        const invitation = { ...(await inviteMember(createAuth(env), tenant, email, role)), acceptAt: new URL("/invitations", env.BETTER_AUTH_URL).href };
        const text = [
          `${invitation.email} ${invitation.alreadyInvited ? "was already invited" : "is invited"} to ${await name()} as ${role}, until ${invitation.expiresAt}.`,
          `No email was sent. Ask them to open ${invitation.acceptAt}, sign in with this exact email address and accept. Their email must be verified first.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: invitation };
      }),
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from the company",
      description:
        "Remove a person from your company by email. Only a company admin may do this; for anyone else it returns a 403 error. " +
        "They lose access to this company's data on their very next call, in every AI app. Their other companies and the data they saved here are not touched. " +
        "Tell the user who will be removed and get their yes first. To undo it, the person must be invited again.",
      inputSchema: z.strictObject({ email: Email.describe("The email address of the person to remove, as list_company_members shows it.") }),
      outputSchema: z.object({ email: z.string(), name: z.string(), role: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) =>
      runTool("remove_member", tenant, app, async () => {
        requireAdmin(tenant, "remove people");
        const removed = await removeMember(createAuth(env), tenant, email);
        return {
          content: [{ type: "text" as const, text: `${removed.name} <${removed.email}> (${removed.role}) is no longer in ${await name()}. Their access has ended.` }],
          structuredContent: removed,
        };
      }),
  );

  // The same settings as something an app can attach to a chat. The address names
  // no company: which one it is comes from the token, so there is nothing to guess.
  server.registerResource(
    "company-settings",
    "company://settings",
    {
      title: "Company settings",
      description: "Your company's currency, financial year and large-order amount, and your own role.",
      mimeType: "application/json",
      // Never in a shared cache: the same address means another company for another caller.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri) =>
      logged("resource company://settings", tenant, app, async (note) => {
        const [company, settings] = await Promise.all([name(), companySettings(tenant, note)]);
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ company, yourRole: isAdmin(tenant) ? "admin" : "member", ...settings }) }] };
      }).catch(() => {
        // The log has the reason. The client gets no database message.
        throw new Error("The company's settings could not be read just now. Try again in a few seconds.");
      }),
  );
}
