-- 0005: what the normalized design can do that the flat sheet couldn't, and a
-- way to give a real company its own copy of the demo data.

-- 1. The insert anomaly, solved. In the flat sheet a product exists only as a
--    copy on an order line, so a new product can't be recorded until someone
--    buys it. In sales.products it can: Demo Traders adds Olive Oil to its
--    catalog before the first sale.
INSERT INTO sales.products (org_id, name, category_id, list_price)
SELECT 'demo', 'Olive Oil 1L', category_id, 2900.00
FROM sales.categories
WHERE org_id = 'demo' AND name = 'Cooking Oil';

-- 2. Copy the demo company's data (the flat sheet and every sales table) into
--    another company, so a signed-in person has sales to ask about. Used by
--    scripts/seed-company.ts and by the tests; the MCP tools never call it
--    (they run read-only). The ids stay the same: they can't clash, because
--    org_id is part of every key.
--    Returns the number of orders copied, or 0 if that company already has data
--    (so running it twice changes nothing).
CREATE FUNCTION sales.copy_demo_company(target_org text) RETURNS integer
LANGUAGE plpgsql
-- An empty search_path and fully qualified names: the function can't be tricked
-- into using some other table that happens to have the same name.
SET search_path = ''
AS $$
BEGIN
  IF target_org IS NULL OR btrim(target_org) = '' OR target_org = 'demo' THEN
    RAISE EXCEPTION 'copy_demo_company needs a company id other than the demo company';
  END IF;
  IF EXISTS (SELECT 1 FROM sales.customers WHERE org_id = target_org)
     OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = target_org) THEN
    RETURN 0;
  END IF;

  INSERT INTO staging.flat_sales
    (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
  SELECT target_org, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
  FROM staging.flat_sales WHERE org_id = 'demo';

  INSERT INTO sales.customers (org_id, customer_id, name, email, city)
  SELECT target_org, customer_id, name, email, city FROM sales.customers WHERE org_id = 'demo';

  INSERT INTO sales.categories (org_id, category_id, name)
  SELECT target_org, category_id, name FROM sales.categories WHERE org_id = 'demo';

  INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
  SELECT target_org, product_id, name, category_id, list_price FROM sales.products WHERE org_id = 'demo';

  INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
  SELECT target_org, order_id, customer_id, order_date FROM sales.orders WHERE org_id = 'demo';

  INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
  SELECT target_org, order_id, line_no, product_id, quantity, unit_price FROM sales.order_items WHERE org_id = 'demo';

  RETURN (SELECT count(*)::integer FROM sales.orders WHERE org_id = target_org);
END;
$$;
COMMENT ON FUNCTION sales.copy_demo_company(text) IS 'Copies the demo company''s sales data into another company (used by the seed script and tests, never by the MCP tools).';
