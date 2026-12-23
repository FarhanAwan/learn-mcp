// Embeddings: text in, 1,024 numbers out (book lesson 19.13, field guide F4).
//
// Two embedders with the same shape:
//
//   workers-ai  the real model, bge-m3 on Workers AI. The Worker calls it through
//               its AI binding; scripts on your machine call the same model over
//               Cloudflare's REST API (scripts/workers-ai.ts).
//   test        a small, offline stand-in for the tests. It hashes the words of a
//               text into 1,024 numbers, so texts that share words come out close.
//               It knows nothing about meaning ("PO" and "purchase order" share no
//               word), which is exactly why the real model is measured separately.
//
// A passage and a question must be embedded by the SAME model. Each model has its
// own idea of what each of the 1,024 positions means, so a bge-m3 vector next to
// a test vector is like comparing a price in rupees with one in dirhams without a
// rate: the numbers look alike and mean nothing. So every stored vector keeps its
// model's name, and the search only compares vectors of one model.
//
// This file imports nothing from the Workers runtime, so the scripts can use it too.

export const DIMENSIONS = 1024;

/** The real model. */
export const BGE_M3 = "@cf/baai/bge-m3";
/** The offline test embedder. Bump the version if its maths ever changes, so old vectors aren't compared with new ones. */
export const TEST_MODEL = "test-hash-v1";

export type Embedder = Readonly<{
  /** Stored beside every vector it makes. */
  model: string;
  /** One vector per text, in the same order. Fails loudly rather than return a wrong-sized vector. */
  embed: (texts: string[]) => Promise<number[][]>;
}>;

/** The model gave no usable answer. Nothing was saved. */
export class EmbeddingFailed extends Error {}

/**
 * The lowest similarity (1 - cosine distance) a passage or product must reach to
 * count as an answer. Below it, the search abstains. Each model spreads its
 * similarities differently, so each has its own thresholds, chosen by running the
 * question sets (evals/retrieval.json for policies, evals/products.json for
 * products) at several thresholds: see NOTES.md.
 */
export const THRESHOLDS: Readonly<Record<string, { policy: number; product: number }>> = {
  [BGE_M3]: { policy: 0.5, product: 0.5 },
  [TEST_MODEL]: { policy: 0.3, product: 0.2 },
};

export function thresholdsFor(model: string) {
  const found = THRESHOLDS[model];
  if (!found) throw new Error(`No search threshold is set for the model ${model}.`);
  return found;
}

/** Check the model's answer: one vector per text, each exactly DIMENSIONS finite numbers. */
export function checkVectors(vectors: unknown, count: number, model: string): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== count) {
    throw new EmbeddingFailed(`${model} returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${count} texts.`);
  }
  for (const [i, vector] of vectors.entries()) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new EmbeddingFailed(`${model} returned ${Array.isArray(vector) ? vector.length : "no"} numbers for text ${i + 1}; expected ${DIMENSIONS}. Check the model and the vector(${DIMENSIONS}) columns.`);
    }
    if (!vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingFailed(`${model} returned something that isn't a number for text ${i + 1}.`);
    }
  }
  return vectors as number[][];
}

/** The model's raw answer, as either shape bge-m3 sends: { data } for text input, { response } for contexts. */
export function vectorsFromOutput(output: unknown): unknown {
  const o = (output ?? {}) as { data?: unknown; response?: unknown };
  return o.data ?? o.response;
}

// bge-m3 takes a list of texts per call. Small batches keep each call well inside
// its limits; the policies here have tens of rules, not thousands.
const BATCH = 20;

/** Run any "texts in, raw answer out" call in batches, and check every vector. */
export async function embedInBatches(model: string, texts: string[], run: (batch: string[]) => Promise<unknown>): Promise<number[][]> {
  if (texts.some((t) => t.trim() === "")) throw new EmbeddingFailed("An empty text can't be embedded.");
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    let raw: unknown;
    try {
      raw = await run(batch);
    } catch (err) {
      const reason = err instanceof Error ? err.message.slice(0, 300) : "unknown error";
      throw new EmbeddingFailed(`${model} could not be reached: ${reason}`, { cause: err });
    }
    out.push(...checkVectors(vectorsFromOutput(raw), batch.length, model));
  }
  return out;
}

/** bge-m3 through the Worker's AI binding. */
export function workersAiEmbedder(ai: Ai): Embedder {
  return {
    model: BGE_M3,
    embed: (texts) => embedInBatches(BGE_M3, texts, (batch) => ai.run(BGE_M3, { text: batch })),
  };
}

// ---------------------------------------------------------------------------
// The test embedder
// ---------------------------------------------------------------------------

// Words that say nothing about what a text is about.
const STOP = new Set(
  "a an and are as at be by can do does for from has have how i if in is it its may me my no not of on or our than that the their there they this to up we what when which who will with you your".split(" "),
);

/** Lower case, words only, common words dropped, a crude plural/verb ending cut ("orders" and "order" match). */
export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9%]+/g) ?? [])
    .filter((w) => !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w));
}

// FNV-1a: a fast, fixed hash, so the same word always lands on the same position.
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** One text as 1,024 numbers: each word adds 1 (or -1) at a position picked by its hash. Same text, same numbers, every time. */
export function testVector(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  // A small constant part, so a text with no useful word still has a direction
  // (a vector of zeros has no direction, and cosine distance would be undefined).
  v[0] = 0.05;
  for (const w of words(text)) {
    const h = hash(w);
    const i = 1 + (h % (DIMENSIONS - 1));
    v[i] = (v[i] ?? 0) + ((h >>> 16) & 1 ? 1 : -1);
  }
  const length = Math.hypot(...v);
  return v.map((n) => n / length);
}

export const testEmbedder: Embedder = {
  model: TEST_MODEL,
  embed: async (texts) => embedInBatches(TEST_MODEL, texts, async (batch) => ({ data: batch.map(testVector) })),
};

/** The embedder the Worker uses: the EMBEDDER setting in cloudflare.config.ts picks it. */
export function embedderFor(env: { EMBEDDER: string; AI: Ai }): Embedder {
  if (env.EMBEDDER === "test") return testEmbedder;
  if (env.EMBEDDER === "workers-ai") return workersAiEmbedder(env.AI);
  throw new Error("EMBEDDER must be test or workers-ai.");
}

/** A vector as pgvector's text form, '[0.1,0.2,...]', sent as a query parameter and cast with ::vector. */
export const vectorLiteral = (vector: number[]) => `[${vector.join(",")}]`;

/** Cosine similarity of two vectors, in plain maths: what 1 - (a <=> b) gives in Postgres. */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return dot / Math.sqrt(na * nb);
}
