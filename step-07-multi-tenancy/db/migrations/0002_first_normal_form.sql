-- 0002: first normal form (1NF).
--
-- The rule: every cell holds ONE value, and there are no repeating groups.
--
-- What breaks it in staging.flat_sales: six rows squeeze two products into one
-- row, as lists in four cells at once, for example
--   product_name 'Green Tea 250g; Black Tea 900g', unit_price '450.00; 1350.00', quantity '11; 7'.
-- A query can't add up '450.00; 1350.00', and "how many Black Tea did we sell?"
-- misses every Black Tea hidden inside a list.
--
-- The fix: one row per product per order. We split each list on ';' and keep
-- the items in step (the 1st product goes with the 1st price and 1st quantity).
-- Each cell also gets a real type (integer, date, numeric), so a value that
-- isn't a number or a date stops the migration instead of slipping in.
--
-- The key of the 1NF table is (org_id, order_no, product_name): one order lists
-- a product once. The customer and product details are still copied onto every
-- row; that is the job of 2NF and 3NF.

-- Refuse a row whose lists have different lengths: we couldn't tell which
-- price goes with which product, and guessing would invent sales.
DO $$
DECLARE bad integer;
BEGIN
  SELECT count(*) INTO bad
  FROM staging.flat_sales
  WHERE cardinality(string_to_array(product_name, ';')) <> cardinality(string_to_array(category, ';'))
     OR cardinality(string_to_array(product_name, ';')) <> cardinality(string_to_array(unit_price, ';'))
     OR cardinality(string_to_array(product_name, ';')) <> cardinality(string_to_array(quantity, ';'));
  IF bad > 0 THEN
    RAISE EXCEPTION '% flat_sales row(s) have lists of different lengths; fix them before normalizing', bad;
  END IF;
END $$;

CREATE TABLE staging.sales_1nf (
  org_id         text          NOT NULL,
  order_no       integer       NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  product_name   text          NOT NULL,
  category       text          NOT NULL,
  unit_price     numeric(12,2) NOT NULL,
  quantity       integer       NOT NULL,
  source_row_no  integer       NOT NULL,
  PRIMARY KEY (org_id, order_no, product_name)
);
COMMENT ON TABLE staging.sales_1nf IS 'Step 1 of normalizing: one product per row and one value per cell (1NF). Dropped again by 0004.';

-- unnest(...) WITH ORDINALITY turns a list into rows numbered 1, 2, ...; the
-- same number picks the matching item from the other lists with split_part.
INSERT INTO staging.sales_1nf
  (org_id, order_no, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity, source_row_no)
SELECT f.org_id,
       trim(f.order_no)::integer,
       trim(f.order_date)::date,
       trim(f.customer_name),
       lower(trim(f.customer_email)),
       trim(f.customer_city),
       trim(item.product),
       trim(split_part(f.category,   ';', item.pos::integer)),
       trim(split_part(f.unit_price, ';', item.pos::integer))::numeric(12,2),
       trim(split_part(f.quantity,   ';', item.pos::integer))::integer,
       f.row_no
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(string_to_array(f.product_name, ';')) WITH ORDINALITY AS item(product, pos);
