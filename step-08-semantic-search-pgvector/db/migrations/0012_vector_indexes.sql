-- 0012: HNSW indexes for the embeddings (book lesson 19.14).
--
-- Without an index, a search compares the question with EVERY passage of the
-- company and sorts them (a sequential scan): exact, and quick while a company has
-- tens or a few thousand passages. HNSW is a graph of near neighbours that finds
-- close vectors without reading them all: much faster on big tables, but
-- approximate (it may miss a true neighbour now and then).
--
-- At this step's size the planner rightly keeps the sequential scan (NOTES.md shows
-- the EXPLAIN output). The index is here so the plan is ready when a company's
-- documents grow, and vector_cosine_ops matches the <=> operator the search uses
-- (an index built for another distance is never used).
--
-- One trap with shared tables: the index holds every company's passages. An index
-- scan finds the nearest vectors of ALL companies first, and only then do the
-- org_id filter and row-level security drop the other companies' rows. With a
-- small company among big ones, that can leave fewer than three rows, or none:
-- a false "not covered". pgvector 0.8 can keep scanning until enough rows pass the
-- filter (hnsw.iterative_scan), and the search turns that on (src/policies.ts).

CREATE INDEX policy_passages_embedding_hnsw ON sales.policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON sales.products USING hnsw (description_embedding vector_cosine_ops);
