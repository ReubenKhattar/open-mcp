import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, DEFAULT_SPACE_ID, runWithSpace } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

const OTHER_SPACE = "spc_work";

describe("Space isolation", () => {
  let instance: OpenMcpAppInstance;
  let defaultNoteId = "";
  let workNoteId = "";
  let workMemberId = "";
  let mcpTokenApp: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    await instance.db.query(
      `insert into spaces (id, name, slug, version) values ($1, 'Work', 'work', 1)`,
      [OTHER_SPACE],
    );

    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Default record", body: "alpha isolation token", kind: "task" }),
    });
    defaultNoteId = (created.body.note as { id: string }).id;

    await runWithSpace(OTHER_SPACE, async () => {
      const member = await instance.notesStore.createMember({ name: "Work Bot", handle: "work-bot", kind: "bot" });
      workMemberId = member.id;
      const note = await instance.notesStore.createNote({
        title: "Work record",
        body: "bravo isolation token",
        kind: "task",
      });
      workNoteId = note.id;
    });

    const tokenDb = await createDbClient({ pgliteDataDir: "memory://" });
    mcpTokenApp = await createOpenMcpApp({
      db: tokenDb,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      staticToken: "mcp-space-token",
      mcpTokenSpace: DEFAULT_SPACE_ID,
    });
  });

  afterAll(async () => {
    await instance.close();
    await mcpTokenApp.close();
  });

  async function json(path: string, init?: RequestInit & { space?: string }) {
    const headers = {
      ...adminHeaders(),
      ...(init?.space ? { "X-Open-MCP-Space": init.space } : {}),
      ...(init?.headers ?? {}),
    };
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, { ...init, headers });
    const body = (await res.json()) as Record<string, unknown>;
    return { res, body };
  }

  it("requires X-Open-MCP-Space on Space-scoped record lists", async () => {
    const listed = await json("/api/board", { headers: { "X-Open-MCP-Space": "" } });
    expect(listed.res.status).toBe(400);
    expect(listed.body).toMatchObject({ code: "space_required" });
    const scoped = await json("/api/board", { space: "spc_default" });
    expect(scoped.res.status).toBe(200);
    const notes = scoped.body.notes as { id: string; title: string; spaceId: string; spaceSlug: string }[];
    expect(notes.some((note) => note.id === defaultNoteId)).toBe(true);
    expect(notes.some((note) => note.id === workNoteId)).toBe(false);
    expect(notes.find((note) => note.id === defaultNoteId)?.spaceId).toBe("spc_default");
    expect(notes.find((note) => note.id === defaultNoteId)?.spaceSlug).toBe("default");
  });

  it("cross-Space record id returns 404 not_found", async () => {
    const missing = await json(`/api/board/${workNoteId}`);
    expect(missing.res.status).toBe(404);
    expect(missing.body).toEqual({ error: "not_found", code: "not_found" });

    const visible = await json(`/api/board/${workNoteId}`, { space: OTHER_SPACE });
    expect(visible.res.status).toBe(200);
    expect((visible.body.note as { title: string }).title).toBe("Work record");
  });

  it("cross-Space member id returns 404 not_found", async () => {
    const missing = await json(`/api/directory/${workMemberId}`, { method: "PATCH", body: JSON.stringify({ role: "Nope" }) });
    expect(missing.res.status).toBe(404);
  });

  it("filters board counts and search to the selected Space", async () => {
    const work = await json("/api/board", { space: "work" });
    const notes = work.body.notes as { id: string }[];
    expect(notes.map((note) => note.id)).toEqual([workNoteId]);

    const searchDefault = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${(await instance.keyStore.createKey({ label: "search-default" })).token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_notes", arguments: { query: "isolation token" } },
      }),
    });
    const searchBody = (await searchDefault.json()) as { result: { content: { text: string }[] } };
    expect(searchBody.result.content[0].text).toContain("Default record");
    expect(searchBody.result.content[0].text).not.toContain("Work record");
  });

  it("filters SSE events to the selected Space", async () => {
    const stream = await instance.app.request("http://127.0.0.1:3000/api/events", {
      headers: { ...adminHeaders(), "X-Open-MCP-Space": OTHER_SPACE },
    });
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    expect(reader).toBeTruthy();
    const decoder = new TextDecoder();
    let buffer = "";
    const hello = await reader!.read();
    buffer += decoder.decode(hello.value);

    await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Default SSE", kind: "task" }),
    });
    await runWithSpace(OTHER_SPACE, () =>
      instance.notesStore.createNote({ title: "Work SSE", kind: "task" }),
    );

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !buffer.includes("Work SSE") && !buffer.includes("record_updated") && !buffer.includes("event: board")) {
      const chunk = await Promise.race([
        reader!.read(),
        new Promise<{ done: boolean; value?: Uint8Array }>((resolve) => setTimeout(() => resolve({ done: false }), 200)),
      ]);
      if (chunk.value) buffer += decoder.decode(chunk.value);
      if (buffer.includes("event: board") || buffer.includes("event: record_updated")) break;
    }
    await reader!.cancel();
    expect(buffer.includes("Default SSE")).toBe(false);
    expect(buffer.includes("event: hello") || buffer.includes("hello")).toBe(true);
    expect(buffer.includes("\"spaceId\":\"spc_work\"") || buffer.includes("\"spaceSlug\":\"work\"")).toBe(true);
  });

  it("binds MCP_TOKEN to one Space and rejects a different space argument", async () => {
    const denied = await mcpTokenApp.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer mcp-space-token",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "list_notes", arguments: { space: "spc_other" } },
      }),
    });
    const body = (await denied.json()) as { error?: { code: number; message: string } };
    expect(body.error?.code).toBe(-32004);
    expect(body.error?.message).toBe("Not found.");
  });

  it("creates a Space from Add Space", async () => {
    const created = await json("/api/spaces", {
      method: "POST",
      body: JSON.stringify({ name: "Nope", slug: "nope" }),
    });
    expect(created.res.status).toBe(201);
    expect((created.body.space as { slug: string }).slug).toBe("nope");
  });
});
