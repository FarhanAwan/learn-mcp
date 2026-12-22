import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BGE_M3, checkVectors, cosineSimilarity, DIMENSIONS, EmbeddingFailed, embedderFor, TEST_MODEL, testEmbedder, testVector, workersAiEmbedder } from "../src/embed";
import { DocumentRejected, MAX_DOCUMENT_CHARS, splitDocument } from "../src/passages";
import { citeOrAbstain } from "../src/policies";

// No database and no network here: the embedders, the splitting and cite-or-abstain.

/** A stand-in for the AI binding that answers whatever we tell it to. */
const fakeAi = (answer: (texts: string[]) => unknown) => ({ run: async (_model: string, input: { text: string[] }) => answer(input.text) }) as unknown as Ai;

describe("learn-mcp-step-08 embedders", () => {
  it("the tests use the offline test embedder, never the real model", () => {
    expect(embedderFor(env).model).toBe(TEST_MODEL);
  });

  it("the test embedder gives 1,024 numbers of length 1, the same every time", async () => {
    const [a, b] = await testEmbedder.embed(["Refunds are paid as a credit note.", "Refunds are paid as a credit note."]);
    expect(a).toHaveLength(DIMENSIONS);
    expect(a).toEqual(b);
    expect(Math.hypot(...(a ?? []))).toBeCloseTo(1, 10);
  });

  it("the test embedder puts texts that share words closer than texts that don't", () => {
    const q = testVector("Can opened items be returned?");
    expect(cosineSimilarity(q, testVector("Opened items can't be returned."))).toBeGreaterThan(cosineSimilarity(q, testVector("Payment is by bank transfer only.")));
  });

  it("the real model through the AI binding: one checked vector per text, in batches", async () => {
    const calls: number[] = [];
    const ai = fakeAi((texts) => {
      calls.push(texts.length);
      return { shape: [texts.length, DIMENSIONS], data: texts.map(() => new Array(DIMENSIONS).fill(0.5)) };
    });
    const vectors = await workersAiEmbedder(ai).embed(Array.from({ length: 45 }, (_, i) => `rule ${i}`));
    expect(vectors).toHaveLength(45);
    expect(calls).toEqual([20, 20, 5]);
    expect(workersAiEmbedder(ai).model).toBe(BGE_M3);
  });

  it("fails loudly when the model gives a vector of the wrong size, missing vectors or no answer", async () => {
    const wrongSize = fakeAi((texts) => ({ data: texts.map(() => new Array(768).fill(0.1)) }));
    await expect(workersAiEmbedder(wrongSize).embed(["a rule"])).rejects.toThrow(/768 numbers .* expected 1024/);
    const tooFew = fakeAi(() => ({ data: [] }));
    await expect(workersAiEmbedder(tooFew).embed(["a rule"])).rejects.toBeInstanceOf(EmbeddingFailed);
    const broken = fakeAi(() => {
      throw new Error("model unavailable");
    });
    await expect(workersAiEmbedder(broken).embed(["a rule"])).rejects.toThrow(/could not be reached: model unavailable/);
    expect(() => checkVectors([[...new Array(DIMENSIONS - 1).fill(0), Number.NaN]], 1, "x")).toThrow(EmbeddingFailed);
    await expect(testEmbedder.embed(["  "])).rejects.toThrow(/empty/);
  });
});

describe("learn-mcp-step-08 one rule per passage", () => {
  it("keeps each rule with its line number in the document, and the title", () => {
    const doc = splitDocument("returns.md", "# Returns\r\n\r\n1. Unopened goods may be returned.\n\n## Old rules\n2. Opened items are never taken back.\n");
    expect(doc).toEqual({
      documentId: "returns.md",
      title: "Returns",
      passages: [
        { line: 3, content: "1. Unopened goods may be returned." },
        { line: 6, content: "2. Opened items are never taken back." },
      ],
    });
  });

  it("refuses, with a message that says what to change, a bad name, no title, no rules and anything too large", () => {
    const refusal = (id: string, text: string) => {
      try {
        splitDocument(id, text);
        return "accepted";
      } catch (err) {
        expect(err).toBeInstanceOf(DocumentRejected);
        return (err as Error).message;
      }
    };
    expect(refusal("../secrets.md", "# T\n1. x")).toMatch(/lower-case/);
    expect(refusal("Returns.MD", "# T\n1. x")).toMatch(/lower-case/);
    expect(refusal("returns.md", "1. a rule with no title")).toMatch(/title/);
    expect(refusal("returns.md", "# Only a title\n\n")).toMatch(/no rules/);
    expect(refusal("returns.md", `# T\n${"x".repeat(MAX_DOCUMENT_CHARS)}`)).toMatch(/too large/);
    expect(refusal("returns.md", `# T\n1. ${"x".repeat(1_001)}`)).toMatch(/Line 2 .* limit for one rule/);
    expect(refusal("returns.md", `# T\n${Array.from({ length: 101 }, (_, i) => `${i}. r`).join("\n")}`)).toMatch(/101 rules/);
  });

  it("splits every sample policy into rules that each cite a line", () => {
    const files = (import.meta as unknown as { glob: (p: string, o: object) => Record<string, string> }).glob("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(files)).toHaveLength(6);
    for (const [path, text] of Object.entries(files)) {
      const doc = splitDocument(path.split("/").pop() ?? "", text);
      const lines = text.split("\n");
      for (const p of doc.passages) expect(lines[p.line - 1]?.trim(), path).toBe(p.content);
      expect(doc.passages.every((p) => /^\d+\. /.test(p.content)), path).toBe(true);
    }
  });
});

describe("learn-mcp-step-08 cite or abstain", () => {
  const found = [{ similarity: 0.71 }, { similarity: 0.52 }, { similarity: 0.49 }];
  it("keeps what reaches the threshold", () => {
    expect(citeOrAbstain(found, 0.5)).toEqual({ abstained: false, best: 0.71, kept: [{ similarity: 0.71 }, { similarity: 0.52 }] });
  });
  it("abstains, and returns nothing, when even the closest is below it", () => {
    expect(citeOrAbstain(found, 0.8)).toEqual({ abstained: true, best: 0.71, kept: [] });
    expect(citeOrAbstain([], 0.5)).toEqual({ abstained: true, best: null, kept: [] });
  });
});
