// The SQL behind search_sales_policy, find_products and add_policy_document.
//
// The same two guards as every other query: $1 is ALWAYS the caller's company and
// every table filters on it, and the transaction these run in (forTenant) has the
// company set, so row-level security filters again. A search by meaning is just
// another SELECT, ordered by distance instead of by date.
//
// Imports use the .ts ending because `npm run embed` (Node, no bundler) runs this file too.

import type { Query } from "./db";
import { vectorLiteral } from "./embed.ts";
import type { SplitDocument } from "./passages.ts";

export type FoundPassage = { document: string; title: string; line: number; text: string; similarity: number };
export type FoundProduct = { productId: number; name: string; category: string; listPrice: number; description: string; similarity: number };

/**
 * If the planner ever uses the HNSW index (0012), let it keep scanning until enough
 * rows of THIS company pass the filters, in exact distance order. Without this, an
 * index scan over every company's passages could hand back fewer than `limit` rows,
 * or none, for a small company: a false "not covered". Only for this transaction.
 */
const scanUntilEnough = (query: Query) => query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)");

/**
 * The passages nearest in meaning to a question, closest first, for ONE company,
 * compared only with passages embedded by the same model. Similarity is
 * 1 - cosine distance: 1 means the same direction, 0 means unrelated.
 */
export async function nearestPassages(query: Query, orgId: string, vector: number[], model: string, limit: number): Promise<FoundPassage[]> {
  await scanUntilEnough(query);
  return query<FoundPassage>(
    `SELECT p.document_id AS document, d.title, p.line, p.content AS text,
            round((1 - (p.embedding <=> $2::vector))::numeric, 4)::float8 AS similarity
     FROM sales.policy_passages AS p
     JOIN sales.policy_documents AS d ON d.org_id = $1 AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector, p.document_id, p.line
     LIMIT $4`,
    [orgId, vectorLiteral(vector), model, limit],
  );
}

/** The products whose descriptions are nearest in meaning to a request, for ONE company. */
export async function nearestProducts(query: Query, orgId: string, vector: number[], model: string, limit: number): Promise<FoundProduct[]> {
  await scanUntilEnough(query);
  return query<FoundProduct>(
    `SELECT p.product_id AS "productId", p.name, c.name AS category, p.list_price::float8 AS "listPrice", p.description,
            round((1 - (p.description_embedding <=> $2::vector))::numeric, 4)::float8 AS similarity
     FROM sales.products AS p
     JOIN sales.categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY p.description_embedding <=> $2::vector, p.product_id
     LIMIT $4`,
    [orgId, vectorLiteral(vector), model, limit],
  );
}

/**
 * Cite or abstain (book lesson 19.15). Keep only results at or above the
 * threshold. If none is, abstain: return nothing rather than the closest wrong
 * rule, because a model handed a wrong rule tends to present it as the answer.
 */
export function citeOrAbstain<T extends { similarity: number }>(found: T[], threshold: number) {
  const kept = found.filter((f) => f.similarity >= threshold);
  return { abstained: kept.length === 0, best: found[0]?.similarity ?? null, kept };
}

/**
 * Store a document, replacing the previous version of the same document of this
 * company: one transaction (the caller's), so a search never sees half of it.
 * `vectors` holds one embedding per passage, in order.
 */
export async function savePolicyDocument(query: Query, orgId: string, doc: SplitDocument, vectors: number[][], model: string) {
  if (vectors.length !== doc.passages.length) throw new Error("One embedding per passage is needed.");
  const [saved] = await query<{ version: number }>(
    `INSERT INTO sales.policy_documents AS d (org_id, document_id, title) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, document_id) DO UPDATE
       SET title = EXCLUDED.title, version = d.version + 1, updated_at = now()
       WHERE d.org_id = $1
     RETURNING version`,
    [orgId, doc.documentId, doc.title],
  );
  if (!saved) throw new Error("The document was not saved.");
  const removed = await query("DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2 RETURNING line", [orgId, doc.documentId]);
  // One statement for all the passages: the arrays are unpacked side by side.
  await query(
    `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, x.line, x.content, x.embedding::vector, $6
     FROM unnest($3::int[], $4::text[], $5::text[]) AS x (line, content, embedding)`,
    [orgId, doc.documentId, doc.passages.map((p) => p.line), doc.passages.map((p) => p.content), vectors.map(vectorLiteral), model],
  );
  return { document: doc.documentId, title: doc.title, version: saved.version, passages: doc.passages.length, replacedPassages: removed.length };
}

/** Products with a description but no embedding from this model yet. */
export function productsToEmbed(query: Query, orgId: string, model: string) {
  return query<{ productId: number; name: string; description: string }>(
    `SELECT p.product_id AS "productId", p.name, p.description
     FROM sales.products AS p
     WHERE p.org_id = $1 AND p.description IS NOT NULL AND p.description_model IS DISTINCT FROM $2
     ORDER BY p.product_id`,
    [orgId, model],
  );
}

/** What is embedded for a product: its name and its sentence. */
export const productText = (p: { name: string; description: string }) => `${p.name}: ${p.description}`;

export async function saveProductEmbeddings(query: Query, orgId: string, rows: { productId: number; vector: number[] }[], model: string): Promise<number> {
  const updated = await query(
    `UPDATE sales.products AS p
     SET description_embedding = x.embedding::vector, description_model = $2
     FROM unnest($3::int[], $4::text[]) AS x (product_id, embedding)
     WHERE p.org_id = $1 AND p.product_id = x.product_id
     RETURNING p.product_id`,
    [orgId, model, rows.map((r) => r.productId), rows.map((r) => vectorLiteral(r.vector))],
  );
  return updated.length;
}
