// Scoring the retrieval question set (book lesson 19.16), shared by the tests
// (CI, with the test embedder) and `npm run eval:retrieval` (the real model).
//
// Two numbers, both "higher is better":
//   foundInTop3         of the questions the policies answer: how many got the
//                       expected document and line among the passages returned
//   correctAbstentions  of the questions they don't answer: how many abstained
//
// A search here is the same maths as the database's: embed the passages and the
// question with one model, rank the company's passages by cosine similarity, keep
// the top three, then cite or abstain at the threshold. The tests check that
// pgvector ranks them the same way (test/retrieval.test.ts).

import { cosineSimilarity, type Embedder } from "../src/embed.ts";
import { splitDocument, textToEmbed } from "../src/passages.ts";
import { citeOrAbstain } from "../src/policies.ts";

export type Expect = { document: string; line: number } | "abstain";
export type Question = { company: string; question: string; expect: Expect };
export type Hit = { document: string; line: number; similarity: number };
/** The nearest passages of one company's policies, closest first, before any threshold. */
export type Search = (company: string, question: string) => Promise<Hit[]>;

export type Report = {
  model: string;
  threshold: number;
  foundInTop3: number;
  answerable: number;
  correctAbstentions: number;
  offTopic: number;
  /** One line per question that didn't do what it should. */
  misses: string[];
};

export const TOP = 3;

/** Run every question, decide cite-or-abstain at the threshold, and count. */
export async function scoreRetrieval(model: string, questions: Question[], search: Search, threshold: number): Promise<Report> {
  const report: Report = { model, threshold, foundInTop3: 0, answerable: 0, correctAbstentions: 0, offTopic: 0, misses: [] };
  for (const q of questions) {
    const hits = (await search(q.company, q.question)).slice(0, TOP);
    const { abstained, kept, best } = citeOrAbstain(hits, threshold);
    const got = abstained ? `abstained (best ${best})` : kept.map((h) => `${h.document}:${h.line} (${h.similarity})`).join(", ");
    if (q.expect === "abstain") {
      report.offTopic++;
      if (abstained) report.correctAbstentions++;
      else report.misses.push(`${q.company} "${q.question}": should abstain, got ${got}`);
    } else {
      report.answerable++;
      const { document, line } = q.expect;
      if (kept.some((h) => h.document === document && h.line === line)) report.foundInTop3++;
      else report.misses.push(`${q.company} "${q.question}": expected ${document}:${line}, got ${got}`);
    }
  }
  return report;
}

export type PolicyFile = { documentId: string; text: string };

/** Policy files by company, from paths like ".../company-a/discounts.md". */
export function policyCorpus(files: Record<string, string>): Record<string, PolicyFile[]> {
  const corpus: Record<string, PolicyFile[]> = {};
  for (const [path, text] of Object.entries(files)) {
    const [company, documentId] = path.split("/").slice(-2);
    if (!company || !documentId) continue;
    (corpus[company] ??= []).push({ documentId, text });
  }
  return corpus;
}

/** Search in plain maths, no database: embed every passage once, then rank by cosine similarity. */
export async function inMemorySearch(embedder: Embedder, corpus: Record<string, PolicyFile[]>): Promise<Search> {
  const index: Record<string, (Hit & { vector: number[] })[]> = {};
  for (const [company, files] of Object.entries(corpus)) {
    const passages = files.flatMap((f) => {
      const doc = splitDocument(f.documentId, f.text);
      return doc.passages.map((p) => ({ document: doc.documentId, line: p.line, text: textToEmbed(doc.title, p) }));
    });
    const vectors = await embedder.embed(passages.map((p) => p.text));
    index[company] = passages.map((p, i) => ({ document: p.document, line: p.line, similarity: 0, vector: vectors[i] ?? [] }));
  }
  return async (company, question) => {
    const [q] = await embedder.embed([question]);
    return (index[company] ?? [])
      .map((p) => ({ document: p.document, line: p.line, exact: cosineSimilarity(q ?? [], p.vector) }))
      .sort((a, b) => b.exact - a.exact || a.document.localeCompare(b.document) || a.line - b.line)
      .slice(0, TOP)
      .map((p) => ({ document: p.document, line: p.line, similarity: Math.round(p.exact * 10_000) / 10_000 }));
  };
}

export const summary = (r: Report) =>
  `${r.model} at threshold ${r.threshold}: found in top ${TOP} ${r.foundInTop3}/${r.answerable}, abstained rightly ${r.correctAbstentions}/${r.offTopic}`;
