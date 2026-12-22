-- 0007: row-level security. The database itself keeps each company's rows apart.
--
-- Every query already filters on org_id. This is the second guard, for the day
-- one of them forgets. Think of a bank's locker room: the clerk should bring only
-- your box, but even if the clerk reaches for the wrong one, it stays locked.
--
--   ENABLE   switches the policies on for ordinary roles.
--   FORCE    applies them to the table's owner too. (A role with BYPASSRLS still
--            skips them, and Neon's own owner role has it. That is one more reason
--            the Worker never signs in as the owner.)
--   USING       which existing rows a query may see, change or delete.
--   WITH CHECK  which rows it may write. Without this line PostgreSQL would reuse
--               USING; it is written out so nobody has to know that.
--
-- app.tenant_id is set for one transaction by forTenant() in src/db.ts. The
-- "true" in current_setting means "null if it was never set". Null equals
-- nothing, so a query with no company sees no rows and can write none: it fails
-- closed. On a reused connection the leftover value is an empty string, which
-- matches nothing either, because no row may have an empty org_id.
--
-- The policy is for every role, not only sales_connector, so the owner's scripts
-- set the company in the same way (see 0008 and scripts/seed-company.ts). From
-- here on, a migration that touches rows must start with
--   SELECT set_config('app.tenant_id', '<company>', true);

-- The sales tables already refuse an empty org_id (0004). The flat sheet didn't.
ALTER TABLE staging.flat_sales ADD CONSTRAINT flat_sales_org_id_not_empty CHECK (org_id <> '');

ALTER TABLE sales.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.customers FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.categories FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.products FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.products FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.orders FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.order_items FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON staging.flat_sales FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
