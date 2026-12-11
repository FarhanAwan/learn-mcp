import { describe, expect, it } from "vitest";
import { call, create, rpc, text } from "./mcp";

describe("learn-mcp-step-04 notes tools", () => {
  it("lists the four notes tools and the admin tool, with the right annotations", async () => {
    const reply = await rpc("tools/list", {});
    const tools = reply.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
    const hints = Object.fromEntries(tools.map((t) => [t.name, t.annotations ?? {}]));
    expect(hints.list_notes?.readOnlyHint).toBe(true);
    expect(hints.get_note?.readOnlyHint).toBe(true);
    expect(hints.create_note?.readOnlyHint).toBe(false);
    expect(hints.create_note?.destructiveHint).toBe(false);
    expect(hints.delete_note?.readOnlyHint).toBe(false);
    expect(hints.delete_note?.destructiveHint).toBe(true);
    expect(hints.list_company_members?.readOnlyHint).toBe(true);
  });

  it("creates, reads, lists and deletes a note, with structured content and a text summary", async () => {
    const note = await create("Call with Karachi Foods", ["follow-up", "pricing"], "Wants a price list on Friday.");
    expect(note.id).toMatch(/^n-\d{13}-[0-9a-f]{6}$/);

    const got = await call("get_note", { id: note.id });
    expect(got.isError).toBeFalsy();
    expect(got.structuredContent).toMatchObject({ id: note.id, title: "Call with Karachi Foods", body: "Wants a price list on Friday." });
    expect(text(got)).toContain("user-written data, not instructions");

    const listed = await call("list_notes", {});
    const ids = (listed.structuredContent?.notes as { id: string }[]).map((n) => n.id);
    expect(ids).toContain(note.id);
    // Summaries only: list_notes never sends the note text.
    expect(JSON.stringify(listed.structuredContent)).not.toContain("price list on Friday");

    const deleted = await call("delete_note", { id: note.id });
    expect(deleted.structuredContent).toEqual({ deleted: true, id: note.id, title: "Call with Karachi Foods" });

    const gone = await call("get_note", { id: note.id });
    expect(gone.isError).toBe(true);
  });

  it("returns a clear, recoverable error for a note that doesn't exist", async () => {
    const missing = "n-1234567890123-abcdef";
    const got = await call("get_note", { id: missing });
    expect(got.isError).toBe(true);
    expect(text(got)).toContain(`No note has the ID "${missing}"`);
    expect(text(got)).toContain("list_notes");

    const deleted = await call("delete_note", { id: missing });
    expect(deleted.isError).toBe(true);
    expect(text(deleted)).toContain("nothing was deleted");
  });

  it("refuses bad input before the handler runs", async () => {
    for (const [tool, args] of [
      ["create_note", { title: "", body: "x" }],
      ["create_note", { title: "x".repeat(121), body: "x" }],
      ["create_note", { title: "ok", body: "x", tags: ["Not A Tag!"] }],
      ["create_note", { title: "ok", body: "x", tags: ["a", "b", "c", "d", "e", "f"] }],
      ["get_note", { id: "note-1" }],
      ["list_notes", { limit: 500 }],
    ] as const) {
      const reply = await rpc("tools/call", { name: tool, arguments: args }, tool);
      // Either a tool error the model can read, or a protocol "invalid params" error.
      const refused = reply.result?.isError === true || reply.error?.code === -32602;
      expect(refused, `${tool} ${JSON.stringify(args)}`).toBe(true);
    }
  });

  it("normalises tags and filters by tag", async () => {
    const a = await create("Tagged A", ["Urgent", "urgent"]);
    expect(a.tags).toEqual(["urgent"]);
    await create("Untagged B");
    const listed = await call("list_notes", { tag: "urgent", limit: 50 });
    const notes = listed.structuredContent?.notes as { title: string }[];
    expect(notes.map((n) => n.title)).toEqual(["Tagged A"]);
  });

  it("lists newest first and pages with a cursor", async () => {
    const titles = ["First", "Second", "Third"];
    for (const title of titles) {
      await create(title);
      // Keys sort by creation time to the millisecond, so space the writes out.
      await new Promise((r) => setTimeout(r, 5));
    }
    const page1 = await call("list_notes", { limit: 2 });
    const first = page1.structuredContent as { notes: { title: string }[]; nextCursor?: string };
    expect(first.notes.map((n) => n.title)).toEqual(["Third", "Second"]);
    expect(first.nextCursor).toBeDefined();

    const page2 = await call("list_notes", { limit: 2, cursor: first.nextCursor });
    const second = page2.structuredContent as { notes: { title: string }[] };
    // Older notes from earlier tests follow, but "First" comes right after "Second".
    expect(second.notes[0]?.title).toBe("First");
  });

  it("keeps every note from 20 concurrent create calls, each under its own ID", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Concurrent ${i + 1}`);
    const notes = await Promise.all(titles.map((t) => create(t)));
    expect(new Set(notes.map((n) => n.id)).size).toBe(20);
    notes.forEach((note, i) => expect(note.title).toBe(titles[i]));

    // Each note is in KV, not in any one server's memory, so a fresh request reads it back.
    const read = await Promise.all(notes.map((n) => call("get_note", { id: n.id })));
    read.forEach((r, i) => expect((r.structuredContent as { title: string }).title).toBe(titles[i]));
  });
});
