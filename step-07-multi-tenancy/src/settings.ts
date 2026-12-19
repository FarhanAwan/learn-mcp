// Each company's own settings: stored in its own database (row-level security as
// always) and cached in Workers KV under a key that starts with the company.
//
// The database is the truth and KV is a copy. An update writes the database first
// and then clears the copy. KV needs a moment to spread a change (Cloudflare says
// 60 seconds or more in other locations), so a setting can look a little old
// there. That is fine for a currency or a threshold, and it is why nobody's role
// or membership is ever cached.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { errorCode, forTenant, type Query } from "./db";
import { type TenantContext, tenantKey } from "./tenant";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

export const SettingsFields = {
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Use a three-letter currency code in capitals, for example PKR.")
    .refine((code) => CURRENCIES.has(code), "That isn't a known currency code. Use one like PKR, AED or USD.")
    .describe("The currency the company's amounts are recorded in, as a three-letter code such as PKR. A label only: changing it converts nothing."),
  fiscalYearStartMonth: z.number().int().min(1).max(12).describe("The month the company's financial year starts, 1 (January) to 12 (December)."),
  salesThreshold: z.number().min(0.01).max(999_999_999_999).multipleOf(0.01).describe("An order worth MORE than this amount counts as a large order."),
};

const Settings = z.object(SettingsFields);
export type CompanySettings = z.infer<typeof Settings>;
/** "saved": the company chose its settings. "defaults": it hasn't yet. */
export type LoadedSettings = CompanySettings & { source: "saved" | "defaults" };
const Cached = z.object({ ...SettingsFields, source: z.enum(["saved", "defaults"]) });

/** Used until a company saves its own. */
export const DEFAULT_SETTINGS: CompanySettings = { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 50_000 };

const COLUMNS = `currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"`;

export async function readSettings(query: Query, orgId: string): Promise<LoadedSettings> {
  const [row] = await query<CompanySettings>(`SELECT ${COLUMNS} FROM sales.company_settings WHERE org_id = $1`, [orgId]);
  return row ? { ...row, source: "saved" } : { ...DEFAULT_SETTINGS, source: "defaults" };
}

/** Save only the settings given; the others keep their value (or the default, the first time). */
export async function saveSettings(query: Query, orgId: string, change: Partial<CompanySettings>): Promise<LoadedSettings> {
  const [row] = await query<CompanySettings>(
    `INSERT INTO sales.company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold)
     VALUES ($1, coalesce($2::text, $5::text), coalesce($3::smallint, $6::smallint), coalesce($4::numeric, $7::numeric))
     ON CONFLICT (org_id) DO UPDATE
       SET currency = coalesce($2::text, s.currency),
           fiscal_year_start_month = coalesce($3::smallint, s.fiscal_year_start_month),
           sales_threshold = coalesce($4::numeric, s.sales_threshold),
           updated_at = now()
       WHERE s.org_id = $1
     RETURNING ${COLUMNS}`,
    [
      orgId,
      change.currency ?? null,
      change.fiscalYearStartMonth ?? null,
      change.salesThreshold ?? null,
      DEFAULT_SETTINGS.currency,
      DEFAULT_SETTINGS.fiscalYearStartMonth,
      DEFAULT_SETTINGS.salesThreshold,
    ],
  );
  if (!row) throw new Error("The settings were not saved.");
  return { ...row, source: "saved" };
}

// A copy that was missed by a delete still goes away by itself after this long.
const CACHE_SECONDS = 300;

type DatabaseNote = { onDatabase?: (name: string) => void };

/** The company's settings: from the cache if a good copy is there, else from its database. */
export async function companySettings(ctx: TenantContext, note: DatabaseNote = {}): Promise<LoadedSettings> {
  const key = tenantKey(ctx, "settings");
  // A cache problem must never fail the tool, so both KV calls fall back to the database.
  const copy = await env.SETTINGS_CACHE.get(key, "json").catch(() => null);
  const cached = Cached.safeParse(copy);
  if (cached.success) return cached.data;
  const settings = await forTenant(ctx, (query) => readSettings(query, ctx.orgId), note);
  await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }).catch((err) => console.error("Settings cache write failed:", errorCode(err)));
  return settings;
}

export async function updateCompanySettings(ctx: TenantContext, change: Partial<CompanySettings>, note: DatabaseNote = {}): Promise<LoadedSettings> {
  const saved = await forTenant(ctx, (query) => saveSettings(query, ctx.orgId, change), { ...note, write: true });
  await env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings")).catch((err) => console.error("Settings cache clear failed:", errorCode(err)));
  return saved;
}
