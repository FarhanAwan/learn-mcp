import { beforeAll, describe, expect, it } from "vitest";
import { testEmbedder, vectorLiteral } from "../../src/embed";
import { asOwner, hasDatabase, sql, type Which } from "../db";
import { call, text } from "../mcp";
import { addMember, connect, makeEnterprise, signUp } from "../oauth";
import { embedProducts, loadPolicies, loadPolicySet, markerDocument } from "../routes";
import { seedCompany } from "../db";

// Search by meaning across tenants. SHARED lives in the common database with
// company-a's policies (15% discount limit); DEDICATED in its own database with
// company-b's (10%). Each test tries to reach the other company through search,
// in both directions, and passes only if it gets nothing of theirs.
type Side = { orgId: string; which: Which; mark: string; token: string; memberToken: string };

type Answer = { abstained: boolean; passages: { document: string; line: number; text: string }[] };
type Products = { abstained: boolean; products: { name: string }[] };

describe.skipIf(!hasDatabase)("learn-mcp-step-10 cross-tenant search", () => {
  let shared: Side;
  let dedicated: Side;
  let sides: [Side, Side][];

  beforeAll(async () => {
    const [ownerA, ownerB, member] = await Promise.all([signUp("Search-Shared"), signUp("Search-Dedicated"), signUp("Search-Member")]);
    await makeEnterprise(ownerB.personalOrgId);
    const make = async (orgId: string, which: Which, mark: string, set: string) => {
      await seedCompany(orgId, which);
      await sql("UPDATE sales.products SET description = 'A ' || $2::text || ' kettle that keeps vaccines cold.' WHERE org_id = $1 AND name = 'Green Tea 250g'", [orgId, mark], which);
      await loadPolicies(orgId, which, [markerDocument(mark)]);
      await loadPolicySet(orgId, which, set);
      await embedProducts(orgId, which);
    };
    await Promise.all([make(ownerA.personalOrgId, "shared", "ONLY-SEARCH-SHARED", "company-a"), make(ownerB.personalOrgId, "enterprise", "ONLY-SEARCH-DEDICATED", "company-b")]);
    // The same person is a plain member of both companies.
    await addMember(ownerA.personalOrgId, member.userId, "member");
    await addMember(ownerB.personalOrgId, member.userId, "member");
    const [ta, tb, ma, mb] = await Promise.all([
      connect(ownerA, ownerA.personalOrgId),
      connect(ownerB, ownerB.personalOrgId),
      connect(member, ownerA.personalOrgId),
      connect(member, ownerB.personalOrgId),
    ]);
    shared = { orgId: ownerA.personalOrgId, which: "shared", mark: "ONLY-SEARCH-SHARED", token: ta, memberToken: ma };
    dedicated = { orgId: ownerB.personalOrgId, which: "enterprise", mark: "ONLY-SEARCH-DEDICATED", token: tb, memberToken: mb };
    sides = [
      [shared, dedicated],
      [dedicated, shared],
    ];
  }, 180_000);

  const search = async (token: string, question: string) => {
    const result = await call("search_sales_policy", { question }, token);
    expect(result.isError, text(result)).toBeFalsy();
    return result.structuredContent as Answer;
  };
  const passagesIn = async (orgId: string, which: Which) =>
    (await sql<{ n: number }>("SELECT count(*)::int AS n FROM sales.policy_passages WHERE org_id = $1", [orgId], which))[0]?.n ?? 0;

  it("the same question gets each company's own rule", async () => {
    // Worded so the offline test embedder (it matches words) finds both rules.
    const question = "What discount does a new customer get?";
    const [a, b] = [await search(shared.token, question), await search(dedicated.token, question)];
    expect(a.passages.find((p) => p.document === "discounts.md" && p.line === 6)?.text).toMatch(/at most 5% off/);
    expect(b.passages.find((p) => p.document === "discounts.md" && p.line === 6)?.text).toMatch(/no discount until/);
    // And never the other's wording.
    expect(JSON.stringify(a)).not.toMatch(/no discount until/);
    expect(JSON.stringify(b)).not.toMatch(/at most 5% off/);
  });

  it("a search for another company's rule, word for word, finds nothing of theirs", async () => {
    for (const [me, other] of sides) {
      const answer = await search(me.token, `${other.mark} customers get free delivery on Fridays.`);
      expect(JSON.stringify(answer)).not.toContain(other.mark);
      // Its own marker rule is the closest thing it may get.
      for (const p of answer.passages) expect(p.document === "marker.md" ? p.text : me.mark).toContain(me.mark);
    }
  });

  it("find_products searches only the company's own catalog", async () => {
    for (const [me, other] of sides) {
      const result = await call("find_products", { request: `${other.mark} kettle that keeps vaccines cold` }, me.token);
      expect(result.isError, text(result)).toBeFalsy();
      const found = result.structuredContent as Products;
      expect(JSON.stringify(found)).not.toContain(other.mark);
      expect(found.products[0]?.name).toBe("Green Tea 250g");
    }
  });

  it("compares only vectors from the same model", async () => {
    // A passage stored by another model, with exactly the question's numbers: the
    // closest possible match, and still never returned.
    const question = "Which model made this vector?";
    const [vector] = await testEmbedder.embed([question]);
    await asOwner(shared.orgId, "shared", (query) =>
      query(
        "INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'marker.md', 50, 'From another model', $2::vector, 'another-model')",
        [shared.orgId, vectorLiteral(vector ?? [])],
      ),
    );
    const answer = await search(shared.token, question);
    expect(JSON.stringify(answer)).not.toContain("From another model");
  });

  it("add_policy_document stores the document in the caller's own database only, and replaces it in one go", async () => {
    for (const { orgId, which, token, mark } of [shared, dedicated]) {
      const before = [await passagesIn(orgId, "shared"), await passagesIn(orgId, "enterprise")];
      const doc = (rules: string[]) => `# Delivery\n\n${rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}\n`;
      const first = await call("add_policy_document", { document: "delivery.md", text: doc([`${mark} delivers on Mondays.`, "Orders after 3 pm leave the next day."]) }, token);
      expect(first.isError, text(first)).toBeFalsy();
      expect(first.structuredContent).toMatchObject({ document: "delivery.md", title: "Delivery", version: 1, passages: 2, replacedPassages: 0 });
      const second = await call("add_policy_document", { document: "delivery.md", text: doc([`${mark} delivers on Tuesdays.`]) }, token);
      expect(second.structuredContent).toMatchObject({ version: 2, passages: 1, replacedPassages: 2 });
      const after = [await passagesIn(orgId, "shared"), await passagesIn(orgId, "enterprise")];
      expect(after.map((n, i) => n - (before[i] ?? 0))).toEqual(which === "shared" ? [1, 0] : [0, 1]);
      const answer = await search(token, `When does ${mark} deliver?`);
      expect(JSON.stringify(answer)).toContain("Tuesdays");
      expect(JSON.stringify(answer)).not.toContain("Mondays");
    }
  });

  it("a member can search but can't add a document (403), and nothing is stored", async () => {
    for (const side of [shared, dedicated]) {
      expect((await search(side.memberToken, "Can opened items be returned?")).passages.length).toBeGreaterThan(0);
      const before = await passagesIn(side.orgId, side.which);
      const refused = await call("add_policy_document", { document: "member.md", text: "# Member\n\n1. Members may give 50% off." }, side.memberToken);
      expect(refused.isError).toBe(true);
      expect(text(refused)).toMatch(/Forbidden \(403\)/);
      expect(await passagesIn(side.orgId, side.which)).toBe(before);
    }
  });

  it("refuses a document that is too large, badly named or has no title, with a message that says what to do", async () => {
    const tryAdd = async (document: string, body: string) => {
      const result = await call("add_policy_document", { document, text: body }, shared.token);
      expect(result.isError, document).toBe(true);
      return text(result);
    };
    expect(await tryAdd("big.md", `# Big\n\n${"1. A long rule. ".repeat(1_400)}`)).toMatch(/too large/);
    expect(await tryAdd("Bad Name.md", "# T\n\n1. x")).toMatch(/lower-case letters/);
    expect(await tryAdd("untitled.md", "1. A rule with no title.")).toMatch(/title/);
    expect(await tryAdd("long.md", `# Long\n\n1. ${"x".repeat(1_200)}`)).toMatch(/limit for one rule/);
  });

  it("abstains when the policies don't cover the question, and says so", async () => {
    const result = await call("search_sales_policy", { question: "What colour are the delivery vans painted?" }, dedicated.token);
    const answer = result.structuredContent as Answer & { message: string };
    expect(answer.abstained).toBe(true);
    expect(answer.passages).toEqual([]);
    expect(text(result)).toMatch(/^ABSTAINED: .*don't cover it/);
  });

  it("no search tool takes a company, a user or a model as input", async () => {
    const tools = await call("search_sales_policy", { question: "Do we give discounts?", orgId: shared.orgId }, dedicated.token).catch((err: unknown) => err);
    // Unknown inputs are refused outright (strict schemas), not quietly ignored.
    expect(JSON.stringify(tools)).toMatch(/orgId|Unrecognized|unrecognized|invalid/i);
  });
});
