// npm run compare:search: does find_products need search by WORDS beside search by MEANING?
//
// Runs evals/products.json against the demo catalog on the dev branch (.env.dev)
// three ways and prints how many questions each gets right:
//   words    Postgres full-text search on the name and description (no embeddings)
//   meaning  bge-m3 vectors and cosine similarity, with find_products' threshold
//   hybrid   both lists merged by reciprocal rank fusion (1 / (60 + rank) from each)
// Uses the real model through Workers AI's REST API (.env.embed); add
// --embedder test to try it offline. Reads only; changes nothing.
import { readFileSync } from "node:fs";
import pg from "pg";
import { cosineSimilarity, thresholdsFor } from "../src/embed.ts";
import { productText } from "../src/policies.ts";
import { readConnectionString } from "./env-file.ts";
import { embedderArg } from "./workers-ai.ts";

type Question = { kind: "code" | "meaning" | "abstain"; request: string; expect: string[] | "abstain" };
type Product = { name: string; description: string };
type Ranked = { name: string; score: number }[];

const { questions } = JSON.parse(readFileSync("evals/products.json", "utf8")) as { questions: Question[] };
const embedder = embedderArg(process.argv.slice(2));
const threshold = thresholdsFor(embedder.model).product;
const db = new pg.Client({ connectionString: readConnectionString(".env.dev", "DATABASE_URL") });

/** Run a query for the demo company, as the tools do (company set for one read-only transaction). */
async function asDemo<R>(sql: string, params: unknown[] = []): Promise<R[]> {
  await db.query("BEGIN READ ONLY");
  try {
    await db.query("SELECT set_config('app.tenant_id', 'demo', true)");
    return (await db.query(sql, params)).rows as R[];
  } finally {
    await db.query("ROLLBACK");
  }
}

/** Search by words: every word of the request must appear (English stemming), best ts_rank first. */
const byWords = async (request: string): Promise<Ranked> =>
  (
    await asDemo<{ name: string; score: number }>(
      `SELECT name, ts_rank(to_tsvector('english', name || ' ' || coalesce(description, '')), q)::float8 AS score
       FROM sales.products, plainto_tsquery('english', $1) AS q
       WHERE org_id = 'demo' AND to_tsvector('english', name || ' ' || coalesce(description, '')) @@ q
       ORDER BY score DESC, name`,
      [request],
    )
  ).map((r) => ({ name: r.name, score: r.score }));

await db.connect();
try {
  const products = await asDemo<Product>("SELECT name, description FROM sales.products WHERE org_id = 'demo' AND description IS NOT NULL ORDER BY product_id");
  const vectors = await embedder.embed(products.map(productText));
  const byMeaning = async (request: string): Promise<Ranked> => {
    const [q] = await embedder.embed([request]);
    return products.map((p, i) => ({ name: p.name, score: cosineSimilarity(q ?? [], vectors[i] ?? []) })).sort((a, b) => b.score - a.score);
  };
  const fuse = (words: Ranked, meaning: Ranked): Ranked => {
    const scores = new Map<string, number>();
    const add = (list: Ranked) => list.forEach((r, rank) => scores.set(r.name, (scores.get(r.name) ?? 0) + 1 / (60 + rank + 1)));
    add(words);
    add(meaning.filter((r) => r.score >= threshold));
    return [...scores].map(([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score);
  };

  const ways = { words: 0, meaning: 0, hybrid: 0 };
  console.log(`${questions.length} product questions, ${embedder.model}, meaning threshold ${threshold}\n`);
  for (const q of questions) {
    const words = await byWords(q.request);
    const meaning = await byMeaning(q.request);
    const kept = meaning.filter((r) => r.score >= threshold);
    const results = { words, meaning: kept, hybrid: fuse(words, meaning) };
    const line: string[] = [];
    for (const way of ["words", "meaning", "hybrid"] as const) {
      const top = results[way].slice(0, 3).map((r) => r.name);
      const right = q.expect === "abstain" ? top.length === 0 : top.some((name) => q.expect.includes(name));
      if (right) ways[way] += 1;
      line.push(`${way} ${right ? "right" : "WRONG"} [${top.join(", ") || "nothing"}]`);
    }
    console.log(`${q.kind.padEnd(7)} "${q.request}"  (best meaning ${meaning[0]?.score.toFixed(4)})\n  ${line.join("\n  ")}`);
  }
  console.log(`\nRight: words ${ways.words}/${questions.length}, meaning ${ways.meaning}/${questions.length}, hybrid ${ways.hybrid}/${questions.length}`);
} finally {
  await db.end();
}
