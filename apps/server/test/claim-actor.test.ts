import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("MCP claim actor defaults", () => {
  let instance: OpenMcpAppInstance;
  let noteId = "";
  let unboundToken = "";
  let boundToken = "";
  let memberId = "";

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    const member = await instance.notesStore.createMember({ name: "Alfred", handle: "alfred", kind: "bot" });
    memberId = member.id;
    const unbound = await instance.keyStore.createKey({ label: "man-o-war" });
    const bound = await instance.keyStore.createKey({ label: "alfred-key", memberId });
    unboundToken = unbound.token;
    boundToken = bound.token;
    const created = await instance.app.request("http://127.0.0.1:3000/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1:3000" }),
      body: JSON.stringify({ title: "Claim actor card", kind: "task", body: "claim me" }),
    });
    const body = await created.json() as { note: { id: string } };
    noteId = body.note.id;
  });

  afterAll(async () => {
    await instance.close();
  });

  async function mcp(token: string, args: Record<string, unknown>) {
    const res = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "claim", arguments: args },
      }),
    });
    return await res.json() as {
      result?: { content?: { text: string }[]; isError?: boolean };
      error?: { code: number; message: string };
    };
  }

  it("returns a clear error when an unrestricted unbound key claims with no actor", async () => {
    const result = await mcp(unboundToken, { name: noteId });
    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBe(true);
    const text = result.result?.content?.[0]?.text ?? "";
    expect(text).toContain("not bound to a Directory member");
    expect(text).not.toMatch(/Not found/i);
  });

  it("defaults the claimer to the key's bound member", async () => {
    const result = await mcp(boundToken, { name: noteId, expected_version: (await instance.notesStore.getNoteById(noteId))?.version });
    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();
    expect(result.result?.content?.[0]?.text?.toLowerCase()).toContain("alfred");
    const note = await instance.notesStore.getNoteById(noteId);
    expect(note?.status).toBe("claimed");
    expect(note?.assignedToId).toBe(memberId);
    expect(note?.claimedBy).toBe("alfred");
  });

  it("lets an unbound key claim when actor names a Directory member", async () => {
    await instance.notesStore.updateNote(noteId, { status: "open", claimedBy: "", assignedToId: "" });
    const result = await mcp(unboundToken, { name: noteId, actor: "alfred", expected_version: (await instance.notesStore.getNoteById(noteId))?.version });
    expect(result.error).toBeUndefined();
    expect(result.result?.isError).toBeFalsy();
    const note = await instance.notesStore.getNoteById(noteId);
    expect(note?.assignedToId).toBe(memberId);
  });
});
