-- 0011: search by meaning with pgvector (book lessons 19.13 to 19.16).
--
-- An embedding is a list of numbers a model makes from a piece of text, so that
-- texts with a similar meaning get similar numbers. pgvector stores that list in a
-- column of type vector and finds the nearest ones with <=> (cosine distance:
-- 0 means "points the same way", 2 means "opposite").
--
-- The model is bge-m3 on Workers AI, which gives 1,024 numbers per text, so every
-- column is vector(1024). A vector of another length is refused on insert.
--
-- Two new tables, under the SAME rules as every other business table: org_id in
-- every key, forced row-level security, the connector role with no BYPASSRLS. So
-- searching by meaning adds no new way for one company to see another's documents.
--
--   policy_documents  one row per document of a company, such as discounts.md
--   policy_passages   one row per RULE of a document, with its line number in the
--                     document, so every answer can cite "discounts.md, line 4"
--
-- Each vector also records which model made it (embedding_model). Vectors from two
-- different models can't be compared: their numbers mean different things. The
-- search only compares a question with passages embedded by the same model.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE sales.policy_documents (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  -- A file name such as discounts.md: what a citation names.
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,40}\.md$'),
  title       text        NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 120),
  -- Goes up by one each time an admin replaces the document.
  version     integer     NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);
COMMENT ON TABLE sales.policy_documents IS 'One row per policy document of a company (discounts, returns, credit terms). Its rules are in policy_passages.';

CREATE TABLE sales.policy_passages (
  org_id          text         NOT NULL CHECK (org_id <> ''),
  document_id     text         NOT NULL,
  -- The line of the document this rule is on, counted from 1: the citation.
  line            integer      NOT NULL CHECK (line > 0),
  content         text         NOT NULL CHECK (btrim(content) <> '' AND length(content) <= 1000),
  embedding       vector(1024) NOT NULL,
  embedding_model text         NOT NULL CHECK (embedding_model <> ''),
  PRIMARY KEY (org_id, document_id, line),
  -- A passage belongs to a document of the SAME company. Replacing a document
  -- deletes its old passages with it.
  FOREIGN KEY (org_id, document_id) REFERENCES sales.policy_documents (org_id, document_id) ON DELETE CASCADE
);
COMMENT ON TABLE sales.policy_passages IS 'One row per rule of a policy document, with its line number and its embedding (bge-m3, 1,024 numbers).';

-- Products get a plain description, and its embedding, so they can be found by
-- meaning ("something to clean plates") and not only by name.
ALTER TABLE sales.products
  ADD COLUMN description text CHECK (description IS NULL OR (btrim(description) <> '' AND length(description) <= 500)),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model text,
  -- An embedding without its model, or a model without an embedding, is a mistake.
  ADD CONSTRAINT products_embedding_has_model CHECK ((description_embedding IS NULL) = (description_model IS NULL));

-- The same policy as every other business table.
ALTER TABLE sales.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.policy_documents FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows_only ON sales.policy_passages FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- DELETE too: replacing a document removes its old passages.
GRANT SELECT, INSERT, UPDATE, DELETE ON sales.policy_documents, sales.policy_passages TO sales_connector;
REVOKE TRUNCATE ON sales.policy_documents, sales.policy_passages FROM CURRENT_USER;

-- One plain sentence per sample product, for the demo company. (Rows, so the
-- company is set first: row-level security is forced for the owner too.)
SELECT set_config('app.tenant_id', 'demo', true);
UPDATE sales.products AS p
SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg', 'Long-grain aged rice that cooks fluffy and fragrant, the usual choice for biryani and pulao.'),
  ('Sella Rice 5kg', 'Parboiled long-grain rice that stays firm and separate, popular with restaurants and caterers.'),
  ('Wheat Flour 10kg', 'Whole wheat chakki atta for making roti, chapati and paratha every day.'),
  ('Black Tea 900g', 'Strong loose black tea leaves for the daily milky doodh patti chai.'),
  ('Green Tea 250g', 'Light green tea leaves for kahwa, often drunk after meals to help digestion.'),
  ('Mango Juice 1L', 'Sweet ready-to-drink mango juice in a carton, served chilled in summer.'),
  ('Red Chilli Powder 200g', 'Hot ground red chillies that add heat and colour to curries.'),
  ('Turmeric Powder 200g', 'Ground haldi that gives dal and curries their yellow colour.'),
  ('Garam Masala 100g', 'A warm blend of ground spices such as cardamom, clove and cinnamon, added at the end of cooking.'),
  ('Saffron 1g', 'Precious saffron threads that give rice and desserts a golden colour and a rich aroma.'),
  ('Sunflower Oil 5L', 'Light cooking oil with a mild taste, good for everyday frying.'),
  ('Canola Oil 5L', 'Cooking oil low in saturated fat, for health-conscious households.'),
  ('Banaspati Ghee 1kg', 'Vegetable ghee for rich, traditional cooking and frying parathas.'),
  ('Olive Oil 1L', 'Imported olive oil for salads and light cooking.'),
  ('Salted Crisps 50g', 'Small packet of thin salted potato chips, a quick snack for children.'),
  ('Nimko Mix 400g', 'Crunchy savoury mix of lentils, nuts and fried gram flour sticks to serve with tea.'),
  ('Dish Wash Liquid 1L', 'Lemon liquid soap for washing plates, pots and pans by hand.'),
  ('Laundry Powder 1kg', 'Washing powder for clothes, for machine or hand washing.')
) AS d (name, description)
WHERE p.org_id = 'demo' AND p.name = d.name;

-- Every demo product must have its sentence: a renamed product would otherwise
-- be left without one and quietly never found.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales.products WHERE org_id = 'demo' AND description IS NULL) THEN
    RAISE EXCEPTION 'A demo product has no description: add one to this migration';
  END IF;
END;
$$;

-- The demo-copy function from 0008, now copying the descriptions (and any
-- embeddings) too. Unchanged otherwise: it still works one company at a time.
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

  PERFORM set_config('app.tenant_id', target_org, true);
  IF EXISTS (SELECT 1 FROM sales.customers WHERE org_id = target_org)
     OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = target_org) THEN
    RETURN 0;
  END IF;

  PERFORM set_config('app.tenant_id', 'demo', true);
  SELECT array_agg(t) INTO flat_rows     FROM staging.flat_sales AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO customer_rows FROM sales.customers    AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO category_rows FROM sales.categories   AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO product_rows  FROM sales.products     AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO order_rows    FROM sales.orders       AS t WHERE t.org_id = 'demo';
  SELECT array_agg(t) INTO item_rows     FROM sales.order_items  AS t WHERE t.org_id = 'demo';

  PERFORM set_config('app.tenant_id', target_org, true);
  INSERT INTO staging.flat_sales
    (org_id, row_no, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
  SELECT target_org, r.row_no, r.order_no, r.order_date, r.customer_name, r.customer_email, r.customer_city, r.product_name, r.category, r.unit_price, r.quantity
  FROM unnest(flat_rows) AS r;

  INSERT INTO sales.customers (org_id, customer_id, name, email, city)
  SELECT target_org, r.customer_id, r.name, r.email, r.city FROM unnest(customer_rows) AS r;

  INSERT INTO sales.categories (org_id, category_id, name)
  SELECT target_org, r.category_id, r.name FROM unnest(category_rows) AS r;

  INSERT INTO sales.products (org_id, product_id, name, category_id, list_price, description, description_embedding, description_model)
  SELECT target_org, r.product_id, r.name, r.category_id, r.list_price, r.description, r.description_embedding, r.description_model
  FROM unnest(product_rows) AS r;

  INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
  SELECT target_org, r.order_id, r.customer_id, r.order_date FROM unnest(order_rows) AS r;

  INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
  SELECT target_org, r.order_id, r.line_no, r.product_id, r.quantity, r.unit_price FROM unnest(item_rows) AS r;

  RETURN (SELECT count(*)::integer FROM sales.orders WHERE org_id = target_org);
END;
$$;
