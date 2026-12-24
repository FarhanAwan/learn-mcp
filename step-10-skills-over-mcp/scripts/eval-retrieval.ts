// npm run eval:retrieval: measure the search with the question set (book lesson 19.16).
//
//   npm run eval:retrieval                      the real model (bge-m3), at the threshold in src/embed.ts
//   npm run eval:retrieval -- --embedder test   the offline test embedder, as CI runs it
//   npm run eval:retrieval -- --sweep           also try other thresholds, to choose one
//
// It embeds both companies' policies and every question with one model, ranks
// each company's passages by cosine similarity, and counts found-in-top-3 and
// correct abstentions. It fails (exit code 1) if either number is below the
// baseline in evals/baseline.json, so a change that makes retrieval worse is seen.
// No database is needed: the ranking is the same maths pgvector does, which the
// tests check (test/retrieval.test.ts).
import { readdirSync, readFileSync } from "node:fs";
import { thresholdsFor } from "../src/embed.ts";
import { inMemorySearch, policyCorpus, type Question, scoreRetrieval, summary } from "../evals/score.ts";
import { embedderArg } from "./workers-ai.ts";

type Baseline = Record<string, { foundInTop3: number; correctAbstentions: number }>;

const argv = process.argv.slice(2);
const embedder = embedderArg(argv);
const questions = (JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as { questions: Question[] }).questions;
const baseline = JSON.parse(readFileSync("evals/baseline.json", "utf8")) as Baseline;

const files: Record<string, string> = {};
for (const company of readdirSync("policies")) {
  for (const name of readdirSync(`policies/${company}`)) if (name.endsWith(".md")) files[`${company}/${name}`] = readFileSync(`policies/${company}/${name}`, "utf8");
}

try {
  const search = await inMemorySearch(embedder, policyCorpus(files));
  // Each question is embedded once, then scored at every threshold.
  const cache = new Map<string, Awaited<ReturnType<typeof search>>>();
  const cached: typeof search = async (company, question) => {
    const key = `${company}\n${question}`;
    if (!cache.has(key)) cache.set(key, await search(company, question));
    return cache.get(key) ?? [];
  };

  if (argv.includes("--sweep")) {
    console.log("threshold  found  abstained-rightly");
    for (let t = 0.2; t <= 0.801; t += 0.05) {
      const r = await scoreRetrieval(embedder.model, questions, cached, Math.round(t * 100) / 100);
      console.log(`${r.threshold.toFixed(2).padStart(9)}  ${r.foundInTop3}/${r.answerable}   ${r.correctAbstentions}/${r.offTopic}`);
    }
    console.log("");
  }

  const report = await scoreRetrieval(embedder.model, questions, cached, thresholdsFor(embedder.model).policy);
  console.log(summary(report));
  for (const miss of report.misses) console.log(`  miss: ${miss}`);
  // The similarity of each question's best passage: how far the threshold is from the edge.
  for (const q of questions) {
    const [best] = await cached(q.company, q.question);
    console.log(`  ${q.expect === "abstain" ? "off-topic " : "answerable"} best ${best?.similarity ?? "-"}  ${q.company}: ${q.question}`);
  }

  const floor = baseline[embedder.model];
  if (!floor) throw new Error(`evals/baseline.json has no baseline for ${embedder.model}.`);
  if (report.foundInTop3 < floor.foundInTop3 || report.correctAbstentions < floor.correctAbstentions) {
    console.error(`WORSE than the baseline (found ${floor.foundInTop3}, abstained rightly ${floor.correctAbstentions}).`);
    process.exitCode = 1;
  } else {
    console.log(`At or above the baseline (found ${floor.foundInTop3}, abstained rightly ${floor.correctAbstentions}).`);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
