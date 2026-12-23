// bge-m3 from your own machine, for `npm run embed` and `npm run eval:retrieval`.
//
// The Worker reaches Workers AI through its AI binding and needs no key. A script
// on your laptop has no binding, so it calls the same model over Cloudflare's REST
// API with an API token that may only use Workers AI.
//
// The token and your account ID live in .env.embed (git-ignored):
//   WORKERS_AI_ACCOUNT_ID=<your account ID>
//   WORKERS_AI_API_TOKEN=<a token with the "Workers AI: Read" permission only>
// Deliberately NOT named CLOUDFLARE_API_TOKEN: cf uses a CLOUDFLARE_API_TOKEN it
// finds (in the environment or a .env file) for everything, deploys included.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { BGE_M3, type Embedder, embedInBatches, testEmbedder } from "../src/embed.ts";

export const EMBED_FILE = ".env.embed";

function readEmbedFile(file: string) {
  if (!existsSync(file)) throw new Error(`${file} doesn't exist. See .dev.vars.example for what goes in it.`);
  const values = parseEnv(readFileSync(file, "utf8"));
  const accountId = values.WORKERS_AI_ACCOUNT_ID?.trim() ?? "";
  const token = values.WORKERS_AI_API_TOKEN?.trim() ?? "";
  if (!/^[0-9a-f]{32}$/.test(accountId)) throw new Error(`WORKERS_AI_ACCOUNT_ID in ${file} should be your 32-character account ID.`);
  if (!token || /paste|replace/i.test(token)) throw new Error(`WORKERS_AI_API_TOKEN in ${file} is empty or still the placeholder.`);
  return { accountId, token };
}

/** The real model, called over the REST API. The token is never printed. */
export function restEmbedder(file = EMBED_FILE): Embedder {
  const { accountId, token } = readEmbedFile(file);
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${BGE_M3}`;
  return {
    model: BGE_M3,
    embed: (texts) =>
      embedInBatches(BGE_M3, texts, async (batch) => {
        const response = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ text: batch }),
        });
        const body = (await response.json().catch(() => ({}))) as { success?: boolean; result?: unknown; errors?: { message?: string }[] };
        if (!response.ok || !body.success) {
          throw new Error(`Workers AI answered ${response.status}: ${(body.errors ?? []).map((e) => e.message).join("; ") || "no reason given"}`);
        }
        return body.result;
      }),
  };
}

/** --embedder test picks the offline test embedder; anything else, the real model. */
export function embedderArg(argv: string[]): Embedder {
  const i = argv.indexOf("--embedder");
  const name = i >= 0 ? argv[i + 1] : "workers-ai";
  if (name === "test") return testEmbedder;
  if (name === "workers-ai") return restEmbedder();
  throw new Error("--embedder must be test or workers-ai.");
}
