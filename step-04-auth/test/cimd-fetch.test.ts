import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataDocument, MAX_DOCUMENT_BYTES } from "../src/cimd-fetch";

// The fetcher Better Auth uses for Client ID Metadata Documents. The network is
// replaced by a stub, so these tests check only our rules.
const DOC = "https://app.example.com/oauth/client.json";

function stubFetch(response: Response) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("learn-mcp-step-04 Client ID Metadata Document fetcher", () => {
  it("returns a normal document and never lets fetch() follow a redirect itself", async () => {
    const spy = stubFetch(new Response('{"client_name":"App"}', { status: 200, headers: { "content-type": "application/json" } }));
    const response = await fetchClientMetadataDocument(DOC, { redirect: "error" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ client_name: "App" });
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  for (const status of [301, 302, 303, 307, 308]) {
    it(`hands a ${status} back unfollowed, so Better Auth refuses it`, async () => {
      const spy = stubFetch(new Response(null, { status, headers: { location: "https://169.254.169.254/latest" } }));
      const response = await fetchClientMetadataDocument(DOC);
      expect(response.status).toBe(status);
      expect(response.body).toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
    });
  }

  it("passes 304 Not Modified through, for cimd()'s If-None-Match revalidation", async () => {
    const spy = stubFetch(new Response(null, { status: 304, headers: { etag: '"v1"' } }));
    const response = await fetchClientMetadataDocument(DOC, { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('"v1"');
    const sent = spy.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(sent.headers).get("if-none-match")).toBe('"v1"');
  });

  it("refuses http, private and loopback hosts, and URLs with credentials, before any fetch", async () => {
    const spy = stubFetch(new Response("{}"));
    for (const url of [
      "http://app.example.com/client.json",
      "https://127.0.0.1/client.json",
      "https://10.1.2.3/client.json",
      "https://192.168.0.5/client.json",
      "https://169.254.169.254/latest",
      "https://localhost/client.json",
      "https://[::1]/client.json",
      "https://user:pass@app.example.com/client.json",
    ]) {
      await expect(fetchClientMetadataDocument(url), url).rejects.toThrow(TypeError);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses a document bigger than the size limit", async () => {
    stubFetch(new Response("x".repeat(MAX_DOCUMENT_BYTES + 1), { status: 200 }));
    await expect(fetchClientMetadataDocument(DOC)).rejects.toThrow(/larger than/);
  });
});
