-- The list of tenants: which companies this server serves, on which plan, and
-- which database each one's business data lives in. It sits beside "member", so
-- one query per request answers "may this person in, and where does this company
-- live?" before any sales database is opened (src/tenant.ts).
--
--   tier      shared      the common database, with row-level security
--             enterprise  a database of the company's own
--   database  the name of the Worker's Hyperdrive binding, never a connection string
--   status    closed means every call and every token refresh is refused
--
-- A company with no row here is refused. Falling back to the shared database
-- could put a dedicated company's orders in the wrong place without anyone noticing.

create table "tenants" (
  "org_id" text not null primary key references "organization" ("id") on delete cascade,
  "tier" text not null default 'shared' check ("tier" in ('shared', 'enterprise')),
  "database" text not null default 'HYPERDRIVE',
  "status" text not null default 'active' check ("status" in ('active', 'closed')),
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- The tier and the database must tell the same story.
  check (("tier" = 'shared') = ("database" = 'HYPERDRIVE'))
);

-- A dedicated database belongs to one company only.
create unique index "tenants_one_company_per_dedicated_database" on "tenants" ("database") where "tier" = 'enterprise';
