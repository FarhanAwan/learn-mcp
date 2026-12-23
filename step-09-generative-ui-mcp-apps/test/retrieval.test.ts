import { beforeAll, describe, expect, it } from "vitest";
import baseline from "../evals/baseline.json";
import retrieval from "../evals/retrieval.json";
import { type Hit, inMemorySearch, policyCorpus, type Question, scoreRetrieval, type Search, summary } from "../evals/score";
import { forTenant } from "../src/db";
import { testEmbedder, thresholdsFor } from "../src/embed";
import { nearestPassages, nearestProducts } from "../src/policies";
import { BINDING, hasDatabase } from "./db";
import { call } from "./mcp";
import { connect, makeEnterprise, signUp } from "./oauth";
import { loadPolicySet, POLICY_FILES } from "./routes";

// The retrieval question set in CI (book lesson 19.16). Twelve questions, six per
// company; each must bring back its expected document and line in the top three,
// or abstain. With the test embedder, so no network is needed. If either number
// drops below evals/baseline.json, the build fails. (The real model is measured
// by `npm run eval:retrieval`, with its own baseline.)
const questions = retrieval.questions as Question[];
const floor = baseline[testEmbedder.model as keyof typeof baseline] as { foundInTop3: number; correctAbstentions: number };
const threshold = thresholdsFor(testEmbedder.model).policy;

describe("learn-mcp-step-09 retrieval question set (test embedder)", () => {
  let search: Search;
  beforeAll(async () => {
    search = await inMemorySearch(testEmbedder, policyCorpus(POLICY_FILES));
  });

  it("has twelve questions: per company five the policies answer and one they don't", () => {
    for (const company of ["company-a", "company-b"]) {
      const mine = questions.filter((q) => q.company === company);
      expect(mine.filter((q) => q.expect !== "abstain")).toHaveLength(5);
      expect(mine.filter((q) => q.expect === "abstain")).toHaveLength(1);
    }
  });

  it("every expected citation is a real rule in that company's policies", () => {
    for (const q of questions) {
      const want = q.expect;
      if (want === "abstain") continue;
      const text = Object.entries(POLICY_FILES).find(([path]) => path.endsWith(`/${q.company}/${want.document}`))?.[1];
      expect(text?.split("\n")[want.line - 1], `${q.company} ${want.document}:${want.line}`).toMatch(/^\d+\. /);
    }
  });

  it("scores at least the baseline: found in the top three, and abstained where it should", async () => {
    const report = await scoreRetrieval(testEmbedder.model, questions, search, threshold);
    console.log(summary(report));
    expect(report.foundInTop3, report.misses.join("\n")).toBeGreaterThanOrEqual(floor.foundInTop3);
    expect(report.correctAbstentions, report.misses.join("\n")).toBeGreaterThanOrEqual(floor.correctAbstentions);
  });
});

// The same questions against pgvector: company-a's policies for a company in the
// shared database, company-b's for one in its own database. The database must rank
// exactly as the plain maths does, and the tool must cite or abstain the same way.
describe.skipIf(!hasDatabase)("learn-mcp-step-09 retrieval in the database, through both tiers", () => {
  const companies: Record<string, { orgId: string; database: string; token: string }> = {};
  let memory: Search;

  beforeAll(async () => {
    const [a, b] = await Promise.all([signUp("Eval-A"), signUp("Eval-B")]);
    await makeEnterprise(b.personalOrgId);
    await Promise.all([loadPolicySet(a.personalOrgId, "shared", "company-a"), loadPolicySet(b.personalOrgId, "enterprise", "company-b")]);
    const [ta, tb] = await Promise.all([connect(a, a.personalOrgId), connect(b, b.personalOrgId)]);
    companies["company-a"] = { orgId: a.personalOrgId, database: BINDING.shared, token: ta };
    companies["company-b"] = { orgId: b.personalOrgId, database: BINDING.enterprise, token: tb };
    memory = await inMemorySearch(testEmbedder, policyCorpus(POLICY_FILES));
  }, 120_000);

  const inDatabase: Search = async (company, question) => {
    const c = companies[company];
    if (!c) throw new Error(company);
    const [vector] = await testEmbedder.embed([question]);
    return (await forTenant(c, (query) => nearestPassages(query, c.orgId, vector ?? [], testEmbedder.model, 3))).map(({ document, line, similarity }): Hit => ({ document, line, similarity }));
  };

  it("pgvector ranks every question's passages as the plain maths does", async () => {
    for (const q of questions) {
      const [db, mem] = [await inDatabase(q.company, q.question), await memory(q.company, q.question)];
      expect(db, q.question).toHaveLength(mem.length);
      // pgvector stores 4-byte numbers, so the last digit may differ, and two passages
      // with the same score (a tie) may come out in either order. Anywhere else the
      // two lists must agree passage for passage.
      const key = (h: Hit) => `${h.document}:${h.line}`;
      mem.forEach((m, i) => {
        expect(db[i]?.similarity, q.question).toBeCloseTo(m.similarity, 3);
        if (db[i] && key(db[i]) !== key(m)) {
          const same = db.find((h) => key(h) === key(m))?.similarity ?? db[db.length - 1]?.similarity ?? -1;
          expect(Math.abs(same - m.similarity), `${q.question}: ${key(m)} moved but is not a tie`).toBeLessThan(0.001);
        }
      });
    }
  });

  it("every search lets an HNSW index scan on until enough of the company's rows pass", async () => {
    // Without it, an index over all companies' passages can leave a small company
    // with no rows: a false "not covered" (npm run explain:dev shows it happen).
    const c = companies["company-a"];
    if (!c) throw new Error("company-a");
    const [vector] = await testEmbedder.embed(["returns"]);
    const setting = await forTenant(c, async (query) => {
      await nearestPassages(query, c.orgId, vector ?? [], testEmbedder.model, 3);
      const passages = (await query<{ s: string }>("SELECT current_setting('hnsw.iterative_scan') AS s"))[0]?.s;
      await query("SELECT set_config('hnsw.iterative_scan', 'off', true)");
      await nearestProducts(query, c.orgId, vector ?? [], testEmbedder.model, 3);
      return [passages, (await query<{ s: string }>("SELECT current_setting('hnsw.iterative_scan') AS s"))[0]?.s];
    });
    expect(setting).toEqual(["strict_order", "strict_order"]);
  });

  it("scores the same in the database as in memory, at or above the baseline", async () => {
    const [db, mem] = [await scoreRetrieval(testEmbedder.model, questions, inDatabase, threshold), await scoreRetrieval(testEmbedder.model, questions, memory, threshold)];
    expect({ found: db.foundInTop3, abstained: db.correctAbstentions }).toEqual({ found: mem.foundInTop3, abstained: mem.correctAbstentions });
    expect(db.foundInTop3).toBeGreaterThanOrEqual(floor.foundInTop3);
    expect(db.correctAbstentions).toBeGreaterThanOrEqual(floor.correctAbstentions);
  });

  it("search_sales_policy cites or abstains for each question exactly as the score says", { timeout: 120_000 }, async () => {
    for (const q of questions) {
      const c = companies[q.company];
      const result = await call("search_sales_policy", { question: q.question }, c?.token);
      expect(result.isError, q.question).toBeFalsy();
      const answer = result.structuredContent as { abstained: boolean; threshold: number; passages: Hit[] };
      const expected = (await inDatabase(q.company, q.question)).filter((h) => h.similarity >= threshold);
      expect(answer.threshold).toBe(threshold);
      expect(answer.abstained, q.question).toBe(expected.length === 0);
      expect(answer.passages.map((p) => `${p.document}:${p.line}`), q.question).toEqual(expected.map((h) => `${h.document}:${h.line}`));
    }
  });
});
