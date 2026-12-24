// The tenant router: the one place that turns a tenant context into a database.
//
//   shared tier      the common Neon database, where row-level security keeps the
//                    companies apart
//   enterprise tier  the company's own Neon database, through its own Hyperdrive config
//
// Nothing else in the server knows there is more than one database. A tool asks
// forTenant() (src/db.ts) for its company's data and gets it, whatever the tier.

import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

/** Every database this Worker can reach, by the name the tenants table uses. Adding a dedicated company adds a line here and in cloudflare.config.ts. */
const DATABASES: ReadonlyMap<string, Hyperdrive> = new Map([
  ["HYPERDRIVE", env.HYPERDRIVE],
  ["HYPERDRIVE_ENTERPRISE", env.HYPERDRIVE_ENTERPRISE],
]);

export type TenantDatabase = Readonly<{ name: string; connectionString: string }>;

/** The database for this company. An unknown name is an error, never a quiet fallback to the shared database. */
export function databaseFor(ctx: Pick<TenantContext, "database">): TenantDatabase {
  const hyperdrive = DATABASES.get(ctx.database);
  if (!hyperdrive) throw new Error("This company's database is not set up on this server.");
  return { name: ctx.database, connectionString: hyperdrive.connectionString };
}
