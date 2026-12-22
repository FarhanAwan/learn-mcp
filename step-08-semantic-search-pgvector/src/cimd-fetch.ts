import { isPublicRoutableHost } from "@better-auth/core/utils/host";

// The fetcher Better Auth's cimd() plugin uses to read an AI app's Client ID
// Metadata Document (for example ChatGPT's https://chatgpt.com/oauth/client.json).
// The client_id is an address a stranger chose, so this follows the safe-fetch
// rules from book field guide F3:
//   1. https only, and never to a private or special-use address;
//   2. never follow a redirect: a 301/302/303/307/308 is handed back as it is,
//      and Better Auth then refuses it;
//   3. a short time limit and a small size limit.
// A 304 Not Modified is passed through, because cimd() revalidates a cached
// document with If-None-Match.
//
// A Worker cannot pin the address it connects to (Better Auth's Node fetcher can),
// so rule 1 is checked on the host name only. That is acceptable here because a
// Worker's fetch() reaches the public internet only: there is no private network
// behind this Worker for a crafted address to reach.

/** Better Auth itself caps documents at 5 KB; this repeats the limit with room for headers and whitespace. */
export const MAX_DOCUMENT_BYTES = 16 * 1024;
export const FETCH_TIMEOUT_MS = 5_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchClientMetadataDocument(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // Better Auth may ask for redirect: "error", which a Worker's Request and
  // fetch() refuse ("Invalid redirect value"), so always use "manual" and decide here.
  const request = new Request(input, { ...init, redirect: "manual" });
  const url = new URL(request.url);
  if (url.protocol !== "https:") throw new TypeError("A client metadata document must be served over https.");
  if (url.username || url.password) throw new TypeError("A client metadata document URL may not carry credentials.");
  if (!isPublicRoutableHost(url.hostname)) throw new TypeError("A client metadata document must be on a public host.");
  if (request.method !== "GET" && request.method !== "HEAD") throw new TypeError("Only GET and HEAD are allowed.");

  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(url.href, { method: request.method, headers: request.headers, redirect: "manual", signal });

  if (REDIRECT_STATUSES.has(response.status)) {
    // Hand the redirect back unread; Better Auth refuses any non-200 except 304.
    await response.body?.cancel();
    return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  if (response.status === 304 || request.method === "HEAD" || response.body === null) {
    return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  const body = await readCapped(response.body, MAX_DOCUMENT_BYTES);
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function readCapped(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new TypeError(`The client metadata document is larger than ${limit} bytes.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
