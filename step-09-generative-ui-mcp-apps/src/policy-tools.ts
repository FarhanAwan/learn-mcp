// Search by meaning: the company's own policy documents and product descriptions.
//
// Every search runs for the signed-in company only: the question is embedded
// first (outside the transaction, so no connection waits on the model), then one
// read-only transaction with the company set, as in every other tool. No tool
// here takes a company or user ID, and none knows which database it reaches.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { embedderFor, thresholdsFor } from "./embed.ts";
import { MAX_DOCUMENT_CHARS, MAX_PASSAGE_CHARS, MAX_PASSAGES, splitDocument, textToEmbed } from "./passages.ts";
import { citeOrAbstain, nearestPassages, nearestProducts, savePolicyDocument } from "./policies.ts";
import type { TenantContext } from "./tenant";
import { requireAdmin, runTool } from "./tool-result";

/** How many passages the search looks at, and returns at most. */
const TOP = 3;

const Similarity = z.number().describe("1 - cosine distance to the question: 1 is the same meaning, 0 unrelated");
const Best = z.union([z.number().describe("The closest passage's similarity, even when it was below the threshold"), z.null().describe("Nothing to compare with")]);

const PassageOutput = z.object({
  document: z.string().describe("The document to cite, for example discounts.md"),
  title: z.string(),
  line: z.number().describe("The line of the document to cite"),
  text: z.string().describe("The rule, word for word"),
  similarity: Similarity,
});

const ProductOutput = z.object({
  productId: z.number(),
  name: z.string(),
  category: z.string(),
  listPrice: z.number().describe("Today's catalog price, in the company's currency"),
  description: z.string(),
  similarity: Similarity,
});

export function registerPolicyTools(server: McpServer, tenant: TenantContext, app: string) {
  const embedder = embedderFor(env);
  const thresholds = thresholdsFor(embedder.model);

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the company's sales policies",
      description:
        "Search your company's own sales policy documents (discounts, returns, credit terms and any an admin added) by meaning, " +
        "for questions such as 'can I give 15% off to a new customer?' or 'what is our rule for opened items?'. Ask in the user's own words. " +
        `Returns up to ${TOP} rules, each with its document and line. Answer ONLY from the rules returned, and cite every rule you use as (document, line), for example (discounts.md, line 4). ` +
        "If the result says abstained, the policies don't cover the question: tell the user so plainly and suggest they ask their manager. " +
        "Never answer a policy question from general knowledge, and never present a rule about something else as the answer. " +
        "Each company has its own policies, so the same question can have a different answer in another company.",
      inputSchema: z.strictObject({
        question: z.string().trim().min(3).max(500).describe("The policy question, in the user's own words."),
      }),
      outputSchema: z.object({
        abstained: z.boolean().describe("true: no rule is close enough, so the policies don't cover this question"),
        threshold: z.number().describe("The lowest similarity accepted as an answer"),
        bestSimilarity: Best,
        passages: z.array(PassageOutput),
        message: z.string(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ question }) =>
      runTool("search_sales_policy", tenant, app, async (note) => {
        const [vector] = await embedder.embed([question]);
        const found = await forTenant(tenant, (query) => nearestPassages(query, tenant.orgId, vector ?? [], embedder.model, TOP), note);
        const { abstained, best, kept } = citeOrAbstain(found, thresholds.policy);
        const message = abstained
          ? best === null
            ? "ABSTAINED: your company has no policy documents yet, so there is nothing to answer from. Tell the user, and say a company admin can add one with add_policy_document."
            : `ABSTAINED: none of your company's policy rules is close enough to this question (best similarity ${best}, threshold ${thresholds.policy}). ` +
              "Tell the user the company's policies don't cover it and suggest they ask their manager. Don't answer from general knowledge."
          : `Found ${kept.length} rule(s) in your company's policies. Answer only from these, and cite each rule you use as (document, line).`;
        const lines = kept.map((p) => `- (${p.document}, line ${p.line}) [${p.title}, similarity ${p.similarity}]: ${p.text}`);
        return {
          content: [{ type: "text" as const, text: [message, ...lines].join("\n") }],
          structuredContent: { abstained, threshold: thresholds.policy, bestSimilarity: best, passages: kept, message },
        };
      }),
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in your company's catalog by what they are for, from their descriptions, for requests such as 'something to clean plates' or 'a healthy oil for salads'. " +
        "Returns the closest products with name, category, price and description. Mention only products returned here, by their exact name. " +
        "If the result says abstained, the catalog has nothing close enough: tell the user so instead of suggesting something unrelated. " +
        "To look up orders of a product by its name use list_orders.",
      inputSchema: z.strictObject({
        request: z.string().trim().min(3).max(300).describe("What the user is looking for, in their own words."),
        limit: z.number().int().min(1).max(10).default(5).describe("At most this many products, 1 to 10. Default 5."),
      }),
      outputSchema: z.object({
        abstained: z.boolean().describe("true: no product is close enough"),
        threshold: z.number(),
        bestSimilarity: Best,
        products: z.array(ProductOutput),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ request, limit }) =>
      runTool("find_products", tenant, app, async (note) => {
        const [vector] = await embedder.embed([request]);
        const found = await forTenant(tenant, (query) => nearestProducts(query, tenant.orgId, vector ?? [], embedder.model, limit), note);
        const { abstained, best, kept } = citeOrAbstain(found, thresholds.product);
        const text = abstained
          ? `ABSTAINED: no product in your company's catalog is close enough to this request (best similarity ${best ?? "none"}, threshold ${thresholds.product}). Tell the user the catalog has nothing for it.`
          : [`${kept.length} product(s) in your company's catalog match, closest first:`, ...kept.map((p) => `- ${p.name} (${p.category}, list price ${p.listPrice}, similarity ${p.similarity}): ${p.description}`)].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { abstained, threshold: thresholds.product, bestSimilarity: best, products: kept } };
      }),
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Add a policy document to your company's policies, or replace the document with the same name. Only a company admin may do this; for anyone else it returns a 403 error. " +
        "The text is Markdown: a title line starting with '# ', then one rule per line (numbered, for example '1. ...'). Each line becomes one searchable rule, cited by its line number. " +
        `Limits: ${MAX_DOCUMENT_CHARS} characters, ${MAX_PASSAGES} rules, ${MAX_PASSAGE_CHARS} characters per rule. ` +
        "Replacing a document removes its old rules for everyone in the company, so show the user the document name and the text and get their yes first.",
      inputSchema: z.strictObject({
        document: z
          .string()
          .trim()
          .regex(/^[a-z0-9][a-z0-9-]{0,40}\.md$/, "Use lower-case letters, digits and dashes, ending in .md, for example returns.md.")
          .describe("The document's file name, for example returns.md. An existing name replaces that document."),
        text: z.string().min(1).max(MAX_DOCUMENT_CHARS, `The document is too large: the limit is ${MAX_DOCUMENT_CHARS} characters. Split it into smaller documents, for example one per topic.`).describe("The whole document: a '# Title' line, then one rule per line."),
      }),
      outputSchema: z.object({
        document: z.string(),
        title: z.string(),
        version: z.number().describe("1 for a new document; higher each time it is replaced"),
        passages: z.number().describe("Rules stored"),
        replacedPassages: z.number().describe("Rules of the previous version that were removed"),
      }),
      // It overwrites the previous version (destructive); the same call twice stores the same rules (idempotent), though the version number goes up.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document, text }) =>
      runTool("add_policy_document", tenant, app, async (note) => {
        // Refuse before any work: a member's call costs no embedding.
        requireAdmin(tenant, "add or replace policy documents");
        const doc = splitDocument(document, text);
        // Embed first, outside the transaction, so a slow model holds no database connection.
        const vectors = await embedder.embed(doc.passages.map((p) => textToEmbed(doc.title, p)));
        const saved = await forTenant(tenant, (query) => savePolicyDocument(query, tenant.orgId, doc, vectors, embedder.model), { ...note, write: true });
        const summary =
          `${saved.version === 1 ? "Added" : `Replaced (now version ${saved.version}, ${saved.replacedPassages} old rule(s) removed)`} ` +
          `${saved.document} "${saved.title}" with ${saved.passages} rule(s). search_sales_policy finds them from now on.`;
        return { content: [{ type: "text" as const, text: summary }], structuredContent: saved };
      }),
  );
}
