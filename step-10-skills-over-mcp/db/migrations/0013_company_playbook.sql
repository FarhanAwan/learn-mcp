-- 0013: each company's own playbook, one row per company.
--
-- Its sales targets, product terms and sign-off steps, as a company admin wrote
-- them. The server turns this row into the company-playbook skill (src/skills.ts).
-- "No row" means the company has not written one yet.
--
-- The lines are plain text for people to read. The limits here repeat the tool's,
-- so a row that is too long can't get in by another way either: a skill goes into
-- the model's context, and a huge one would crowd out everything else.

-- A CHECK can't hold a subquery, so the rule for a list of lines is a function.
CREATE FUNCTION sales.short_lines(lines text[], most int) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$ SELECT cardinality(lines) <= most
           AND NOT EXISTS (SELECT 1 FROM unnest(lines) AS l WHERE l IS NULL OR char_length(l) NOT BETWEEN 3 AND 200 OR l ~ '[[:cntrl:]]') $$;

CREATE TABLE sales.company_playbook (
  org_id                 text PRIMARY KEY CHECK (org_id <> ''),
  monthly_revenue_target numeric(14, 2) CHECK (monthly_revenue_target > 0),
  monthly_orders_target  integer CHECK (monthly_orders_target > 0),
  product_terms          text[] NOT NULL DEFAULT '{}' CHECK (sales.short_lines(product_terms, 10)),
  sign_off_steps         text[] NOT NULL DEFAULT '{}' CHECK (sales.short_lines(sign_off_steps, 8)),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE sales.company_playbook IS 'One row per company: its monthly sales targets, product terms and sign-off steps, in the words of its admin. Served as the company-playbook skill.';

ALTER TABLE sales.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.company_playbook FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: the tool can empty a playbook but never removes the row.
GRANT SELECT, INSERT, UPDATE ON sales.company_playbook TO sales_connector;
REVOKE TRUNCATE ON sales.company_playbook FROM CURRENT_USER;
