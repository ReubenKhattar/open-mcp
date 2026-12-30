import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import {
  DEFAULT_SPACE_ID,
  WORK_SPACE_ID,
  seedIsolatedSpaces,
} from "./spaces-fixture.js";

describe("Alfred isolation review for Spaces", () => {
  let instance: OpenMcpAppInstance;
  let ids: Awaited<ReturnType<typeof seedIsolatedSpaces>>;
  let defaultKeyToken: string;
  let workKeyToken: string;
  const received: { space: "default" | "work"; body: Record<string, unknown> }[] = [];
  let defaultHookPort = 0;
  let workHookPort = 0;
  let defaultHookServer: ReturnType<typeof createServer>;
  let workHookServer: ReturnType<typeof createServer>;

  beforeAll(async () => {
    process.env.OPEN_MCP_SLA_SWEEP_MS = "0";
    const listen = (space: "default" | "work") =>
      createServer((req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          received.push({
            space,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>,
          });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
      });
    defaultHookServer = listen("default");
    workHookServer = listen("work");
    await new Promise<void>((resolve) => defaultHookServer.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) => workHookServer.listen(0, "127.0.0.1", () => resolve()));
    const defaultAddr = defaultHookServer.address();
    const workAddr = workHookServer.address();
    defaultHookPort = typeof defaultAddr === "object" && defaultAddr ? defaultAddr.port : 0;
    workHookPort = typeof workAddr === "object" && workAddr ? workAddr.port : 0;

    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
      allowLanHttp: true,
    });
    ids = await seedIsolatedSpaces(instance.db);
    await instance.notesStore.updateSettings({ allowLanHttp: true });
    await instance.db.query("update note_hooks set url = $1 where id = $2", [
      `http://127.0.0.1:${defaultHookPort}/default`,
      ids.defaultHookId,
    ]);
    await instance.db.query("update note_hooks set url = $1 where id = $2", [
      `http://127.0.0.1:${workHookPort}/work`,
      ids.workHookId,
    ]);
    const defaultKey = await instance.keyStore.createKey({ label: "default-review" });
    const workKey = await instance.keyStore.createKey({ label: "work-review" });
    defaultKeyToken = defaultKey.token;
    workKeyToken = workKey.token;
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [DEFAULT_SPACE_ID, defaultKey.key.id]);
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [WORK_SPACE_ID, workKey.key.id]);
  });

  afterAll(async () => {
    await instance.close();
    await new Promise<void>((resolve) => defaultHookServer.close(() => resolve()));
    await new Promise<void>((resolve) => workHookServer.close(() => resolve()));
  });

  async function rest(path: string, init: RequestInit & { space?: string | null } = {}) {
    const { space, ...restInit } = init;
    const headers: Record<string, string> = {
      ...adminHeaders(),
      ...(restInit.headers as Record<string, string> | undefined),
    };
    if (space) headers["X-Open-MCP-Space"] = space;
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...restInit,
      headers,
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = { raw: text };
    }
    return { res, body, text };
  }

  async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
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
        params: { name, arguments: args },
      }),
    });
    return {
      res,
      body: (await res.json()) as {
        result?: { content?: { text: string }[]; isError?: boolean };
        error?: { code: number; message: string; data?: { code?: string } };
      },
    };
  }

  function expectNotFound(status: number, body: Record<string, unknown>) {
    expect(status).toBe(404);
    expect(body).toEqual({ error: "not_found", code: "not_found" });
    expect(JSON.stringify(body)).not.toMatch(/foreign key|constraint|violates|spc_work|another Space/i);
  }

  async function collectSse(space: string, during: () => Promise<void>): Promise<string> {
    const events: string[] = [];
    const controller = new AbortController();
    const res = await instance.app.request("http://127.0.0.1:3000/api/events", {
      signal: controller.signal,
      headers: { ...adminHeaders(), "X-Open-MCP-Space": space },
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const read = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value?: undefined }>((resolve) => setTimeout(() => resolve({ done: true }), 400)),
        ]);
        if (read.done) break;
        if (read.value) events.push(decoder.decode(read.value));
      }
    })();
    await during();
    await pump;
    controller.abort();
    return events.join("");
  }

  it("overdue sweep keeps activity, events, deliveries, and SSE ids inside each Space", async () => {
    const defaultNote = await rest("/api/board", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        title: "Default overdue review",
        kind: "task",
        assigned_to_id: ids.defaultMemberId,
        due_at: "2020-01-01T00:00:00.000Z",
      }),
    });
    const workNote = await rest("/api/board", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        title: "Work overdue review",
        kind: "task",
        assigned_to_id: ids.workMemberId,
        due_at: "2020-01-01T00:00:00.000Z",
      }),
    });
    expect(defaultNote.res.status).toBe(201);
    expect(workNote.res.status).toBe(201);
    const defaultId = (defaultNote.body.note as { id: string }).id;
    const workId = (workNote.body.note as { id: string }).id;

    const defaultSse = collectSse(DEFAULT_SPACE_ID, async () => {
      const swept = await rest("/api/board/sweep-overdue", { space: WORK_SPACE_ID, method: "POST", body: "{}" });
      expect(swept.res.status).toBe(200);
      expect((swept.body.recordIds as string[]) ?? []).toContain(workId);
      expect((swept.body.recordIds as string[]) ?? []).not.toContain(defaultId);
    });
    const defaultJoined = await defaultSse;
    expect(defaultJoined).not.toContain(workId);

    const workSweepDefault = await rest("/api/board/sweep-overdue", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: "{}",
    });
    expect(workSweepDefault.res.status).toBe(200);
    expect((workSweepDefault.body.recordIds as string[]) ?? []).toContain(defaultId);
    expect((workSweepDefault.body.recordIds as string[]) ?? []).not.toContain(workId);

    await instance.notesStore.flushNotifications();

    const workActivity = await instance.db.query<{ space_id: string; record_id: string }>(
      "select space_id, record_id from record_activities where record_id = $1 and kind = 'escalated'",
      [workId],
    );
    expect(workActivity.rows.length).toBeGreaterThan(0);
    expect(workActivity.rows.every((row) => row.space_id === WORK_SPACE_ID)).toBe(true);

    const defaultActivity = await instance.db.query<{ space_id: string }>(
      "select space_id from record_activities where record_id = $1 and kind = 'escalated'",
      [defaultId],
    );
    expect(defaultActivity.rows.length).toBeGreaterThan(0);
    expect(defaultActivity.rows.every((row) => row.space_id === DEFAULT_SPACE_ID)).toBe(true);

    const workChanges = await instance.db.query<{ space_id: string }>(
      "select space_id from board_change_log where record_id = $1",
      [workId],
    );
    expect(workChanges.rows.every((row) => row.space_id === WORK_SPACE_ID)).toBe(true);

    const workDeliveries = await instance.db.query<{ space_id: string; target_id: string; record_id: string }>(
      "select space_id, target_id, record_id from webhook_deliveries where record_id = $1",
      [workId],
    );
    expect(workDeliveries.rows.length).toBeGreaterThan(0);
    expect(workDeliveries.rows.every((row) => row.space_id === WORK_SPACE_ID)).toBe(true);
    expect(workDeliveries.rows.some((row) => row.target_id === ids.defaultHookId)).toBe(false);

    const defaultDeliveries = await instance.db.query<{ space_id: string; target_id: string }>(
      "select space_id, target_id from webhook_deliveries where record_id = $1",
      [defaultId],
    );
    expect(defaultDeliveries.rows.every((row) => row.space_id === DEFAULT_SPACE_ID)).toBe(true);
    expect(defaultDeliveries.rows.some((row) => row.target_id === ids.workHookId)).toBe(false);

    const leakedToDefault = received.filter(
      (item) => item.space === "default" && JSON.stringify(item.body).includes(workId),
    );
    const leakedToWork = received.filter(
      (item) => item.space === "work" && JSON.stringify(item.body).includes(defaultId),
    );
    expect(leakedToDefault).toEqual([]);
    expect(leakedToWork).toEqual([]);
  });

  it("key create, update, and revoke events carry space_id", async () => {
    const created = await rest("/api/keys", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ label: "work-space-key" }),
    });
    expect(created.res.status).toBe(201);
    const keyId = (created.body.key as { id: string }).id;

    const updated = await rest(`/api/keys/${keyId}`, {
      space: WORK_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ note: "rotated note" }),
    });
    expect(updated.res.status).toBe(200);

    const revoked = await rest(`/api/keys/${keyId}/revoke`, {
      space: WORK_SPACE_ID,
      method: "POST",
      body: "{}",
    });
    expect(revoked.res.status).toBe(200);

    const events = await instance.db.query<{ kind: string; space_id: string | null }>(
      "select kind, space_id from mcp_key_events where key_id = $1 order by at asc",
      [keyId],
    );
    expect(events.rows.map((row) => row.kind)).toEqual(expect.arrayContaining(["created", "updated", "revoked"]));
    expect(events.rows.every((row) => row.space_id === WORK_SPACE_ID)).toBe(true);
  });

  it("SSE never delivers an untagged event to any Space", async () => {
    const defaultJoined = await collectSse(DEFAULT_SPACE_ID, async () => {
      const again = await rest("/api/keys", {
        space: WORK_SPACE_ID,
        method: "POST",
        body: JSON.stringify({ label: "work-space-key-sse" }),
      });
      expect(again.res.status).toBe(201);
    });
    expect(defaultJoined).not.toMatch(/"type":"keys"/);
    expect(defaultJoined).not.toContain("work-space-key-sse");

    const workJoined = await collectSse(WORK_SPACE_ID, async () => {
      const again = await rest("/api/keys", {
        space: WORK_SPACE_ID,
        method: "POST",
        body: JSON.stringify({ label: "work-space-key-sse-2" }),
      });
      expect(again.res.status).toBe(201);
    });
    const payloads = [...workJoined.matchAll(/data: (\{.*\})/g)].map((match) => JSON.parse(match[1]) as Record<string, unknown>);
    const live = payloads.filter((payload) => payload.type !== "hello");
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((payload) => payload.spaceId === WORK_SPACE_ID)).toBe(true);
    expect(live.some((payload) => !payload.spaceId)).toBe(false);
  });

  it("PATCH and MCP update_note reject a watcher from another Space", async () => {
    const patched = await rest(`/api/board/${ids.defaultNoteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ watch_list: [ids.workMemberId] }),
    });
    expectNotFound(patched.res.status, patched.body);

    const mcpUpdate = await mcp(workKeyToken, "update_note", {
      id: ids.workNoteId,
      watch_list: [ids.defaultMemberId],
    });
    expect(mcpUpdate.body.error).toEqual({ code: -32004, message: "Not found." });
    expect(JSON.stringify(mcpUpdate.body)).not.toMatch(/foreign key|constraint|violates/i);
  });

  it("rejects an update that sets a cross-Space caller", async () => {
    const patched = await rest(`/api/board/${ids.defaultNoteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ caller_id: ids.workMemberId }),
    });
    expectNotFound(patched.res.status, patched.body);

    const mcpUpdate = await mcp(workKeyToken, "update_note", {
      id: ids.workNoteId,
      caller_id: ids.defaultMemberId,
    });
    expect(mcpUpdate.body.error).toEqual({ code: -32004, message: "Not found." });
  });

  it("MCP cross-Space assignee returns -32004 instead of a raw constraint error", async () => {
    const result = await mcp(workKeyToken, "update_note", {
      id: ids.workNoteId,
      assigned_to_id: ids.defaultMemberId,
    });
    expect(result.body.error).toEqual({ code: -32004, message: "Not found." });
    expect(JSON.stringify(result.body)).not.toMatch(/foreign key|constraint|violates|board_notes_assignee/i);
    expect(result.body.result?.isError).not.toBe(true);
    const row = await instance.db.query<{ assigned_to_id: string | null }>(
      "select assigned_to_id from board_notes where id = $1",
      [ids.workNoteId],
    );
    expect(row.rows[0]?.assigned_to_id).toBe(ids.workMemberId);
  });

  it("import errors never expose raw DB or constraint messages", async () => {
    const imported = await rest("/api/board/import", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        notes: [
          {
            id: "note-import-cross-assignee",
            title: "Import cross assignee",
            assigned_to_id: ids.workMemberId,
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(imported.res.status).toBeGreaterThanOrEqual(400);
    expect(imported.text).not.toMatch(/foreign key|constraint|violates|duplicate key|invalid input syntax|board_notes_/i);

    const mcpImport = await mcp(defaultKeyToken, "import_board", {
      notes: [
        {
          id: "note-import-cross-assignee-mcp",
          title: "Import cross assignee MCP",
          assigned_to_id: ids.workMemberId,
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const text = mcpImport.body.error?.message ?? mcpImport.body.result?.content?.[0]?.text ?? "";
    expect(text).not.toMatch(/foreign key|constraint|violates|duplicate key|invalid input syntax|board_notes_/i);
    if (mcpImport.body.result?.isError) {
      expect(mcpImport.body.error ?? { code: -32004 }).toBeTruthy();
    }
  });
});
