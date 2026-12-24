-- 0009: an index that matches how list_orders pages.
--
-- A page is "the next 20 orders before this date and order number", newest first.
-- With (org_id, order_date, order_id) PostgreSQL jumps straight to that spot and
-- reads 20 entries, on page 1 and on page 500 alike. (OFFSET would read and throw
-- away every earlier row first.) The old index was the first two columns of this
-- one, so it is no longer needed.
CREATE INDEX orders_by_date_and_id ON sales.orders (org_id, order_date, order_id);
DROP INDEX sales.orders_by_date;
