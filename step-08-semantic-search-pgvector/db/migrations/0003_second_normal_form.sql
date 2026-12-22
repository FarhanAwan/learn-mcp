-- 0003: second normal form (2NF).
--
-- The rule: in a table with a composite key, every other column depends on the
-- WHOLE key, not on part of it.
--
-- What breaks it in staging.sales_1nf, whose key is (org_id, order_no, product_name):
--   - order_date, customer_name, customer_email and customer_city depend on the
--     order alone (order_no). An order with 4 products repeats them 4 times.
--   - category depends on the product alone (product_name). Every sale of rice
--     repeats "Rice and Flour".
--   - unit_price and quantity depend on the whole key (this product on this
--     order), so they stay with the order line.
--
-- The fix: one table per thing the key's parts describe.
--   staging.orders_2nf      key (org_id, order_no):              date and customer
--   staging.products_2nf    key (org_id, product_name):          category
--   staging.order_lines_2nf key (org_id, order_no, product_name): quantity and price
--
-- The customer is still copied onto every order. That isn't a 2NF problem (the
-- order key decides it), it's a 3NF problem, fixed in 0004.

CREATE TABLE staging.orders_2nf (
  org_id         text    NOT NULL,
  order_no       integer NOT NULL,
  order_date     date    NOT NULL,
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id       text NOT NULL,
  product_name text NOT NULL,
  category     text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text          NOT NULL,
  order_no     integer       NOT NULL,
  product_name text          NOT NULL,
  line_no      integer       NOT NULL,
  quantity     integer       NOT NULL,
  unit_price   numeric(12,2) NOT NULL,
  PRIMARY KEY (org_id, order_no, product_name),
  FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf (org_id, order_no),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- DISTINCT works because every row of one order carries the same date and
-- customer. If two rows of one order disagreed, the primary key would refuse
-- the second one and this migration would stop: a contradiction, found.
INSERT INTO staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf (org_id, product_name, category)
SELECT DISTINCT org_id, product_name, category
FROM staging.sales_1nf;

-- line_no keeps the spreadsheet's order of the lines inside each order.
INSERT INTO staging.order_lines_2nf (org_id, order_no, product_name, line_no, quantity, unit_price)
SELECT org_id, order_no, product_name,
       row_number() OVER (PARTITION BY org_id, order_no ORDER BY source_row_no, product_name)::integer,
       quantity, unit_price
FROM staging.sales_1nf;
