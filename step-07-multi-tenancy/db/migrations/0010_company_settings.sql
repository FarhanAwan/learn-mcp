-- 0010: each company's own settings, one row per company.
--
-- The server has defaults (src/settings.ts) and this table holds only what a
-- company chose itself, so "no row" means "still on the defaults".
-- The same policy as every other business table: a company sees and writes only
-- its own row.

CREATE TABLE sales.company_settings (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL CHECK (sales_threshold > 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE sales.company_settings IS 'One row per company: the currency its amounts are in, the month its financial year starts, and the order value above which an order counts as large.';

ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.company_settings FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: no tool removes settings, so the connector doesn't get the right.
GRANT SELECT, INSERT, UPDATE ON sales.company_settings TO sales_connector;
REVOKE TRUNCATE ON sales.company_settings FROM CURRENT_USER;
