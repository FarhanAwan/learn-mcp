-- 0008: the demo-copy function, rewritten for row-level security.
--
-- The version from 0005 read the demo company and wrote the new one in the same
-- statement. Under the policies of 0007 a transaction works for ONE company at a
-- time, so this version reads everything as 'demo' into variables, changes the
-- company, and then writes. It works for any role with rights on the tables, not
-- only for one that skips the policies (test/roles.test.ts proves it).
--
-- It stays SECURITY INVOKER (the default): it runs with the caller's rights. A
-- SECURITY DEFINER function runs with its owner's rights and would walk past the
-- policies. CREATE OR REPLACE keeps the rights set in 0006, so only the owner may
-- run it.

CREATE OR REPLACE FUNCTION sales.copy_demo_company(target_org text) RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  flat_rows     staging.flat_sales[];
  customer_rows sales.customers[];
  category_rows sales.categories[];
  product_rows  sales.products[];
  order_rows    sales.orders[];
  item_rows     sales.order_items[];
BEGIN
  IF target_org IS NULL OR btrim(target_org) = '' OR target_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_company needs a company id other than the demo company';
  END IF;

  -- As the target company: does it already have data? Then change nothing.
  PERFORM set_config('app.tenant_id', target_org, true);
  IF EXISTS (SELECT 1 FROM sales.customers WHERE org_id = target_org)
     OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = target_org) THEN
    RETURN 0;
  END IF;

  -- As the demo company: read.
  PERFORM set_config('app.tenant_id', 'demo', true);
  SELECT array_agg(t) INTO flat_rows     FROM staging.flat_sales AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO customer_rows FROM sales.customers    AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO category_rows FROM sales.categories   AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO product_rows  FROM sales.products     AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO order_rows    FROM sales.orders       AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO item_rows     FROM sales.order_items  AS t WHERE t.org_id = 'demo';

  -- As the target company again: write.
  PERFORM set_config('app.tenant_id', target_org, true);
  INSERT INTO staging.flat_sales
    (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
  SELECT target_org, r.row_no, r.order_no, r.order_date, r.customer_name, r.customer_email, r.customer_city, r.product_name, r.category, r.unit_price, r.quantity
  FROM unnest(flat_rows) AS r;

  INSERT INTO sales.customers (org_id, customer_id, name, email, city)
  SELECT target_org, r.customer_id, r.name, r.email, r.city FROM unnest(customer_rows) AS r;

  INSERT INTO sales.categories (org_id, category_id, name)
  SELECT target_org, r.category_id, r.name FROM unnest(category_rows) AS r;

  INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
  SELECT target_org, r.product_id, r.name, r.category_id, r.list_price FROM unnest(product_rows) AS r;

  INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
  SELECT target_org, r.order_id, r.customer_id, r.order_date FROM unnest(order_rows) AS r;

  INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
  SELECT target_org, r.order_id, r.line_no, r.product_id, r.quantity, r.unit_price FROM unnest(item_rows) AS r;

  RETURN (SELECT count(*)::integer FROM sales.orders WHERE org_id = target_org);
END;
$$;
