-- 0006: two roles instead of one.
--
--   The owner (the role these migrations run as) builds and changes the tables.
--   sales_connector is the role the Worker signs in as. It can read and write
--   business rows and nothing else: it can't change a table, switch off a
--   policy, or empty a table in one go. If the server is ever tricked, this is
--   all the damage it can do.
--
-- The role is made here, in SQL, and not in the Neon console: a role made in
-- the console joins neon_superuser and gets BYPASSRLS, which skips every policy
-- that 0007 adds. test/roles.test.ts reads rolbypassrls and fails if it is true.
--
-- NOLOGIN and no password, because this file is in git. scripts/connector-login.ts
-- gives each branch its own random password and switches LOGIN on.

DO $$
BEGIN
  -- A role belongs to the whole branch, not to one schema, so it may exist already
  -- (the test branch drops and rebuilds its schemas on every run).
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sales_connector') THEN
    CREATE ROLE sales_connector NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA sales, staging TO sales_connector;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON sales.customers, sales.categories, sales.products, sales.orders, sales.order_items
  TO sales_connector;
-- The flat sheet is history: compare_designs reads it, nothing writes it.
GRANT SELECT ON staging.flat_sales TO sales_connector;

-- PostgreSQL lets everyone run a new function unless told otherwise. The seed
-- function is for the owner's script only.
REVOKE ALL ON FUNCTION sales.copy_demo_company(text) FROM PUBLIC;

-- Row-level security doesn't apply to TRUNCATE, so neither role may use it, not
-- even the owner (who could give it back to itself, but not by accident).
REVOKE TRUNCATE
  ON sales.customers, sales.categories, sales.products, sales.orders, sales.order_items, staging.flat_sales
  FROM CURRENT_USER;
