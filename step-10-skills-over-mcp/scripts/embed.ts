// npm run embed: load a company's sales policies and embed its products (book lesson 19.13).
//
//   npm run embed     -- <companyId> <policy set>     the deployed server's databases
//   npm run embed:dev -- <companyId> <policy set>     the local databases
//   add --embedder test to use the offline test embedder instead of bge-m3
//
// <policy set> is a folder in policies/, for example company-a. Each .md file there
// becomes one document; each rule line becomes one passage, embedded with bge-m3
// (through Workers AI's REST API: the token is in .env.embed) and stored in the
// company's own database, replacing an earlier version of the same document.
// Then every product of the company whose description has no embedding from this
// model yet gets one.
//
// The company's database comes from the tenants table, as in the Worker, and the
// company is set for the transaction, so row-level security applies here too.
import { readdirSync, readFileSync } from "node:fs";
import { DIMENSIONS } from "../src/embed.ts";
import { splitDocument, textToEmbed } from "../src/passages.ts";
import { productsToEmbed, productText, saveProductEmbeddings, savePolicyDocument } from "../src/policies.ts";
import { companyDatabase, inDatabase } from "./tenants.ts";
import { embedderArg } from "./workers-ai.ts";

const USAGE = "Usage: npm run embed -- <companyId> <policy set: a folder in policies/, for example company-a> [--embedder test]";

async function main(argv: string[]) {
  const live = argv[0] === "--live";
  const args = argv.slice(1).filter((a, i, all) => a !== "--embedder" && all[i - 1] !== "--embedder");
  const [companyId, set] = args;
  if ((argv[0] !== "--live" && argv[0] !== "--local") || !companyId || !set || args.length !== 2) throw new Error(USAGE);
  if (!/^[a-z0-9-]+$/.test(set)) throw new Error(USAGE);
  const files = readdirSync(`policies/${set}`).filter((name) => name.endsWith(".md")).sort();
  if (!files.length) throw new Error(`policies/${set} has no .md files.`);

  const embedder = embedderArg(argv);
  const { tenant, mine } = companyDatabase(live, companyId);
  console.log(`${tenant.name} (${tenant.tier} tier, ${tenant.database}), with ${embedder.model}:`);

  // Split and embed everything first, so the database transaction stays short.
  const documents: { doc: ReturnType<typeof splitDocument>; vectors: number[][] }[] = [];
  for (const file of files) {
    const doc = splitDocument(file, readFileSync(`policies/${set}/${file}`, "utf8"));
    const vectors = await embedder.embed(doc.passages.map((p) => textToEmbed(doc.title, p)));
    documents.push({ doc, vectors });
  }

  await inDatabase(mine, companyId, async (_client, query) => {
    for (const { doc, vectors } of documents) {
      const saved = await savePolicyDocument(query, companyId, doc, vectors, embedder.model);
      console.log(`  ${saved.document}: ${saved.passages} passages, version ${saved.version}${saved.replacedPassages ? ` (replaced ${saved.replacedPassages})` : ""}`);
    }
  });

  const products = await inDatabase(mine, companyId, (_client, query) => productsToEmbed(query, companyId, embedder.model));
  if (products.length) {
    const vectors = await embedder.embed(products.map(productText));
    const rows = products.map((p, i) => ({ productId: p.productId, vector: vectors[i] ?? [] }));
    const n = await inDatabase(mine, companyId, (_client, query) => saveProductEmbeddings(query, companyId, rows, embedder.model));
    console.log(`  products: ${n} descriptions embedded`);
  } else {
    console.log("  products: nothing new to embed (seed the company first if it has no products)");
  }
  console.log(`Every vector has ${DIMENSIONS} numbers (checked before saving).`);
}

main(process.argv.slice(2)).catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
