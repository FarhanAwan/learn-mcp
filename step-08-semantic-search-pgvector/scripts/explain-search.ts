// npm run explain:dev: does a search use the vector index? (book lesson 19.14)
//
// Runs on the dev branch only (.env.dev, and the connector's local string in .env).
// It loads company-a's policies for a small company, asks the planner how it
// would run search_sales_policy's query (EXPLAIN ANALYZE), then adds a big
// neighbour company with 10,000 made-up passages and asks again. Last, it forces
// the HNSW index to show the shared-table trap: without iterative scanning, the
// index finds the nearest passages of ALL companies first, and the small
// company's rows may not be among them. Everything it adds is deleted at the end.
import { readdirSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";
import { testEmbedder, vectorLiteral } from "../src/embed.ts";
import { splitDocument, textToEmbed } from "../src/passages.ts";
import { savePolicyDocument } from "../src/policies.ts";
import { readConnectionString } from "./env-file.ts";

const SMALL = "explain-small-co";
const BIG = "explain-big-co";
const BIG_ROWS = 10_000;

const owner = new pg.Client({ connectionString: readConnectionString(".env.dev", "DATABASE_URL") });
const connectorUrl = parseEnv(readFileSync(".env", "utf8")).CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
if (!connectorUrl) throw new Error("Run npm run db:connector:dev first.");
const connector = new pg.Client({ connectionString: connectorUrl });

// The search's own SQL (src/policies.ts), with the parameters filled in by pg.
const SEARCH = `SELECT p.document_id, p.line, round((1 - (p.embedding <=> $2::vector))::numeric, 4)::float8 AS similarity
  FROM sales.policy_passages AS p
  JOIN sales.policy_documents AS d ON d.org_id = $1 AND d.document_id = p.document_id
  WHERE p.org_id = $1 AND p.embedding_model = $3
  ORDER BY p.embedding <=> $2::vector, p.document_id, p.line LIMIT 3`;

async function asOwner(orgId: string, sql: string, params: unknown[] = []) {
  await owner.query("BEGIN");
  try {
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await owner.query(sql, params);
    await owner.query("COMMIT");
    return result.rows;
  } catch (err) {
    await owner.query("ROLLBACK");
    throw err;
  }
}

/** Run the search as the Worker does: the connector, one transaction, the company set. */
async function search(orgId: string, vector: number[], settings: string[] = [], explain = false) {
  await connector.query("BEGIN READ ONLY");
  try {
    await connector.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const s of settings) await connector.query(s);
    const { rows } = await connector.query(`${explain ? "EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) " : ""}${SEARCH}`, [orgId, vectorLiteral(vector), testEmbedder.model]);
    return rows as Record<string, unknown>[];
  } finally {
    await connector.query("ROLLBACK");
  }
}
const plan = async (orgId: string, vector: number[], settings: string[] = []) =>
  (await search(orgId, vector, settings, true))
    .map((r) => `    ${String(r["QUERY PLAN"]).replace(/'\[[^\]]*\]'::vector/g, "'[the question's 1,024 numbers]'::vector")}`)
    .filter((line) => !/Buffers:|Planning:|Index Searches:|Heap Fetches:/.test(line))
    .join("\n");

async function cleanUp() {
  for (const org of [SMALL, BIG]) await asOwner(org, "DELETE FROM sales.policy_documents WHERE org_id = $1", [org]);
}

await owner.connect();
await connector.connect();
try {
  await cleanUp();
  // The small company: company-a's 17 rules, embedded with the test embedder (the plan doesn't depend on the model).
  for (const file of readdirSync("policies/company-a")) {
    const doc = splitDocument(file, readFileSync(`policies/company-a/${file}`, "utf8"));
    const vectors = await testEmbedder.embed(doc.passages.map((p) => textToEmbed(doc.title, p)));
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [SMALL]);
    await savePolicyDocument(async (text, params) => (await owner.query(text, params)).rows, SMALL, doc, vectors, testEmbedder.model);
    await owner.query("COMMIT");
  }
  await owner.query("ANALYZE sales.policy_passages");
  const [question] = await testEmbedder.embed(["Can I give 15% off to a new customer?"]);
  const q = question ?? [];

  console.log(`1. One company with 17 passages. The plan:\n${await plan(SMALL, q)}\n`);

  // A big neighbour whose passages all lie close to the question (the question plus a
  // little noise), made inside Postgres so 40 MB doesn't cross the network. The worst
  // case for the small company: in the index, every nearest passage is the neighbour's.
  await asOwner(BIG, "INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, 'big.md', 'Big')", [BIG]);
  await asOwner(
    BIG,
    `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, 'big.md', g, 'Made-up rule ' || g, (SELECT array_agg(($4::real[])[i] + (random() - 0.5) * 0.02 ORDER BY i)::vector FROM generate_series(1, 1024) AS i WHERE g > 0), $2
     FROM generate_series(1, $3::int) AS g`,
    [BIG, testEmbedder.model, BIG_ROWS, q],
  );
  await owner.query("ANALYZE sales.policy_passages");
  const size = (await owner.query("SELECT pg_size_pretty(pg_total_relation_size('sales.policy_passages')) AS total, pg_size_pretty(pg_relation_size('sales.policy_passages_embedding_hnsw')) AS hnsw")).rows[0];
  console.log(`2. Plus a neighbour with ${BIG_ROWS} passages (table now ${size.total}, of which the HNSW index ${size.hnsw}).`);
  console.log(`   The small company's search:\n${await plan(SMALL, q)}`);
  console.log(`   The big company's search:\n${await plan(BIG, q)}\n`);

  // Force the HNSW index, to see what it does for the small company. The company's
  // key index is made useless here (org_id || ''), so the index on the vectors is
  // the only way left to order the rows: what a much bigger table would choose.
  const throughHnsw = async (iterative: "off" | "strict_order") => {
    await owner.query("BEGIN");
    try {
      await owner.query("SET LOCAL enable_seqscan = off");
      await owner.query(`SET LOCAL hnsw.iterative_scan = ${iterative}`);
      const sql = `SELECT document_id, line FROM sales.policy_passages WHERE org_id || '' = $1 AND embedding_model = $3 ORDER BY embedding <=> $2::vector LIMIT 3`;
      const params = [SMALL, vectorLiteral(q), testEmbedder.model];
      const used = (await owner.query(`EXPLAIN ${sql}`, params)).rows.map((r) => String(r["QUERY PLAN"])).find((l) => l.includes("Index Scan")) ?? "no index scan";
      const rows = (await owner.query(sql, params)).rows.map((r) => `${r.document_id}:${r.line}`);
      return `${rows.length} rows ${JSON.stringify(rows)}  (${used.trim().replace(/\s+on .*/, "")})`;
    } finally {
      await owner.query("ROLLBACK");
    }
  };
  const exact = (await search(SMALL, q)).map((r) => `${r.document_id}:${r.line}`);
  console.log("3. The HNSW index forced on, for the small company:");
  console.log(`   iterative scan off         : ${await throughHnsw("off")}`);
  console.log(`   iterative scan strict_order: ${await throughHnsw("strict_order")}`);
  console.log(`   the search as it runs      : ${exact.length} rows ${JSON.stringify(exact)}`);
} finally {
  await cleanUp().catch((err: Error) => console.error("clean-up failed:", err.message));
  await owner.query("ANALYZE sales.policy_passages").catch(() => undefined);
  await connector.end();
  await owner.end();
}
