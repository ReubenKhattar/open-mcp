import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  restoreBackup,
  runMigrations,
  writeBackup,
  type DbClient,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS, type ChangeEvent } from "@open-mcp/tools-notes";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { ChangeBus } from "../src/server/events.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import {
  DEFAULT_SPACE_ID,
  WORK_SPACE_ID,
  seedIsolatedSpaces,
} from "./spaces-fixture.js";

type SpaceIdRequired = ChangeEvent extends { spaceId: string; spaceSlug: string } ? true : false;
const spaceIdRequired: SpaceIdRequired = true;

const HOOK = "unit-test-secret-encryption-key-2026";
const PRE_V2 = [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009")];

describe("Alfred review blockers for Spaces", () => {
  let instance: OpenMcpAppInstance;
  let ids: Awaited<ReturnType<typeof seedIsolatedSpaces>>;

  beforeAll(async () => {
    process.env.OPEN_MCP_SLA_SWEEP_MS = "0";
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: HOOK,
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    ids = await seedIsolatedSpaces(instance.db);
  });

  afterAll(async () => {
    await instance.close();
  });

  async function rest(path: string, init: RequestInit & { space?: string } = {}) {
    const { space, ...restInit } = init;
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...restInit,
      headers: {
        ...adminHeaders(),
        ...(space ? { "X-Open-MCP-Space": space } : {}),
        ...(restInit.headers as Record<string, string> | undefined),
      },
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

  it("requires every SSE event to carry a Space and drops untagged events", async () => {
    expect(spaceIdRequired).toBe(true);
    const bus = new ChangeBus();
    const seen: ChangeEvent[] = [];
    bus.subscribe((event) => seen.push(event));
    bus.emit("keys", "key-1", "");
    bus.emit("keys", "key-1", WORK_SPACE_ID);
    expect(seen).toEqual([expect.objectContaining({ type: "keys", recordId: "key-1", spaceId: WORK_SPACE_ID })]);

    const events: string[] = [];
    const controller = new AbortController();
    const res = await instance.app.request("http://127.0.0.1:3000/api/events", {
      signal: controller.signal,
      headers: { ...adminHeaders(), "X-Open-MCP-Space": DEFAULT_SPACE_ID },
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      const deadline = Date.now() + 1200;
      while (Date.now() < deadline) {
        const read = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value?: undefined }>((resolve) => setTimeout(() => resolve({ done: true }), 300)),
        ]);
        if (read.done) break;
        if (read.value) events.push(decoder.decode(read.value));
      }
    })();
    const created = await rest("/api/keys", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ label: "work-sse-key" }),
    });
    expect(created.res.status).toBe(201);
    await pump;
    controller.abort();
    expect(events.join("")).not.toContain("work-sse-key");
    expect(events.join("")).not.toContain((created.body.key as { id?: string } | undefined)?.id ?? "missing-key");
  });

  it("sweeps overdue records inside each Space", async () => {
    const { runWithSpace, listSpaces } = await import("@open-mcp/core");
    for (const space of await listSpaces(instance.db)) {
      await runWithSpace(space.id, () => instance.notesStore.sweepOverdue());
    }
    const defaultActivity = await instance.db.query<{ space_id: string }>(
      "select space_id from record_activities where record_id = $1 and kind = 'escalated'",
      [ids.defaultNoteId],
    );
    const workActivity = await instance.db.query<{ space_id: string }>(
      "select space_id from record_activities where record_id = $1 and kind = 'escalated'",
      [ids.workNoteId],
    );
    expect(defaultActivity.rows[0]?.space_id).toBe(DEFAULT_SPACE_ID);
    expect(workActivity.rows[0]?.space_id).toBe(WORK_SPACE_ID);
  });

  it("rejects a cross-Space watcher and caller on update", async () => {
    const watcher = await rest(`/api/board/${ids.defaultNoteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ watch_list: [ids.workMemberId] }),
    });
    expect(watcher.res.status).toBe(404);
    expect(watcher.body).toEqual({ error: "not_found", code: "not_found" });

    const caller = await rest(`/api/board/${ids.defaultNoteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ caller_id: ids.workMemberId }),
    });
    expect(caller.res.status).toBe(404);
    expect(caller.body).toEqual({ error: "not_found", code: "not_found" });
  });

  it("maps a cross-Space MCP assignee to -32004 and hides import SQL", async () => {
    const key = await instance.keyStore.createKey({ label: "default-review" });
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [DEFAULT_SPACE_ID, key.key.id]);
    const updated = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key.token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "update_note", arguments: { id: ids.defaultNoteId, assigned_to_id: ids.workMemberId } },
      }),
    });
    const body = (await updated.json()) as { error?: { code: number; message: string } };
    expect(body.error).toEqual({ code: -32004, message: "Not found." });

    const imported = await rest("/api/board/import", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        notes: [{ id: "import-cross", title: "Import cross", assigned_to_id: ids.workMemberId }],
      }),
    });
    expect(imported.res.status).toBe(404);
    expect(imported.text).not.toMatch(/constraint|violates|insert into|foreign key/i);
  });

  it("deletes a member who watched a migrated record and keeps record_watchers in sync", async () => {
    const created = await rest("/api/board", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Watched work", kind: "task", watch_list: [ids.workMemberId] }),
    });
    expect(created.res.status).toBe(201);
    const noteId = (created.body.note as { id: string }).id;
    const before = await instance.db.query("select member_id from record_watchers where record_id = $1", [noteId]);
    expect(before.rows).toHaveLength(1);
    const member = await rest(`/api/directory`, { space: WORK_SPACE_ID });
    const workMember = (member.body.members as { id: string; version: number }[]).find((row) => row.id === ids.workMemberId);
    const deleted = await rest(`/api/directory/${ids.workMemberId}`, {
      space: WORK_SPACE_ID,
      method: "DELETE",
      headers: { "If-Match": `"${workMember?.version ?? 1}"` },
    });
    expect(deleted.res.status).toBe(200);
    const after = await instance.db.query("select member_id from record_watchers where member_id = $1", [ids.workMemberId]);
    expect(after.rows).toHaveLength(0);
  });

  it("keeps project_id in sync when a record project changes", async () => {
    const created = await rest("/api/board", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Project sync", kind: "task", project: "Default Inbox" }),
    });
    expect(created.res.status).toBe(201);
    const noteId = (created.body.note as { id: string }).id;
    const patched = await rest(`/api/board/${noteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      headers: { "If-Match": `"${(created.body.note as { version: number }).version}"` },
      body: JSON.stringify({ project: "Inbox" }),
    });
    expect(patched.res.status).toBe(200);
    const row = await instance.db.query<{ project: string; project_id: string | null }>(
      "select project, project_id from board_notes where id = $1",
      [noteId],
    );
    const project = await instance.db.query<{ id: string }>(
      "select id from projects where space_id = $1 and lower(name) = 'inbox'",
      [DEFAULT_SPACE_ID],
    );
    expect(row.rows[0]?.project).toBe("Inbox");
    expect(row.rows[0]?.project_id).toBe(project.rows[0]?.id);
  });

  it("falls back to an exact title in the caller Space when an id-shaped lookup misses", async () => {
    const created = await rest("/api/board", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "note-title-fallback", kind: "task", body: "title fallback" }),
    });
    expect(created.res.status).toBe(201);
    const key = await instance.keyStore.createKey({ label: "work-title" });
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [WORK_SPACE_ID, key.key.id]);
    const read = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key.token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "read_note", arguments: { name: "note-title-fallback" } },
      }),
    });
    const body = (await read.json()) as { result?: { content?: { text: string }[] }; error?: unknown };
    expect(body.error).toBeUndefined();
    expect(body.result?.content?.[0]?.text).toContain("title fallback");
  });

  it("deletes a group that still has members", async () => {
    const groups = await rest("/api/groups", { space: DEFAULT_SPACE_ID });
    const group = (groups.body.groups as { id: string; version: number }[]).find((row) => row.id === ids.defaultGroupId);
    const deleted = await rest(`/api/groups/${ids.defaultGroupId}`, {
      space: DEFAULT_SPACE_ID,
      method: "DELETE",
      headers: { "If-Match": `"${group?.version ?? 1}"` },
    });
    expect(deleted.res.status).toBe(200);
    const members = await instance.db.query("select id from group_members where group_id = $1", [ids.defaultGroupId]);
    expect(members.rows).toHaveLength(0);
  });
});

describe("Space restore, rollback, and migration cleanup", () => {
  it("restores an assigned record and group membership", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-review-restore-"));
    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    await prepareDatabase({
      db,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
    });
    const { NotesStore } = await import("@open-mcp/tools-notes");
    const store = new NotesStore(db, { hookSecret: HOOK, defaultProject: "Inbox" });
    const member = await store.createMember({ name: "Restore Bot", handle: "restore-bot", kind: "bot" });
    const group = await store.createGroup({ name: "Restore Ops" });
    await store.addGroupMember(group.id, member.id, group.version);
    const note = await store.createNote({ title: "Assigned restore", body: "keep assignee", assignedToId: member.id, groupId: group.id });
    const file = await writeBackup({ db, stateDir, backupDir: join(stateDir, "backups"), hookKey: HOOK, reason: "manual" });

    const freshDir = mkdtempSync(join(tmpdir(), "omcp-review-restore-fresh-"));
    const fresh = await createDbClient({ pgliteDataDir: join(freshDir, "db") });
    await prepareDatabase({
      db: fresh,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir: freshDir,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
    });
    await restoreBackup({
      db: fresh,
      stateDir: freshDir,
      backupPath: file,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
      keepKeysInactive: true,
    });
    const restored = await fresh.query<{ assigned_to_id: string; group_id: string }>(
      "select assigned_to_id, group_id from board_notes where id = $1",
      [note.id],
    );
    expect(restored.rows[0]).toMatchObject({ assigned_to_id: member.id, group_id: group.id });
    await db.close();
    await fresh.close();
  });

  it("rolls a pre-Spaces backup back to the PR 1 schema", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-review-rollback-"));
    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    await runMigrations(db, PRE_V2);
    await db.query(
      `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by)
       values ('note-prev2', 'Prev2', 'body', 'Inbox', 'Notes', '', '', 'note', '', '', 'normal', '')`,
    );
    const { ensureDenylist } = await import("@open-mcp/core");
    ensureDenylist(stateDir, [], true);
    const file = await writeBackup({ db, stateDir, backupDir: join(stateDir, "backups"), hookKey: HOOK, reason: "manual" });

    const currentDir = mkdtempSync(join(tmpdir(), "omcp-review-rollback-current-"));
    const current = await createDbClient({ pgliteDataDir: join(currentDir, "db") });
    await prepareDatabase({
      db: current,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir: currentDir,
      backupDir: join(currentDir, "backups"),
      hookKey: HOOK,
    });
    await restoreBackup({
      db: current,
      stateDir: currentDir,
      backupPath: file,
      backupDir: join(currentDir, "backups"),
      hookKey: HOOK,
      keepKeysInactive: true,
      rollbackPreV2: true,
    });
    const spaces = await current.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' and table_name = 'spaces'",
    );
    expect(spaces.rows).toHaveLength(0);
    const columns = await current.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'board_notes' and column_name in ('space_id', 'project_id')",
    );
    expect(columns.rows).toHaveLength(0);
    const note = await current.query<{ title: string }>("select title from board_notes where id = 'note-prev2'");
    expect(note.rows[0]?.title).toBe("Prev2");
    await db.close();
    await current.close();
  });

  it("clears dangling references and comma-separated watch lists during notes_0010", async () => {
    const db: DbClient = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, PRE_V2);
    await db.query(
      `insert into directory_members (id, name, handle, kind, role)
       values ('member-keep', 'Keep', 'keep', 'bot', '')`,
    );
    await db.query(
      `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by, assigned_to_id, watch_list)
       values ('note-dangling', 'Dangling', 'body', 'Inbox', 'Notes', '', '', 'task', '', 'open', 'normal', '', 'missing-member', 'member-keep,missing-watcher')`,
    );
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    const note = await db.query<{ assigned_to_id: string | null }>(
      "select assigned_to_id from board_notes where id = 'note-dangling'",
    );
    expect(note.rows[0]?.assigned_to_id).toBeNull();
    const watchers = await db.query<{ member_id: string }>(
      "select member_id from record_watchers where record_id = 'note-dangling'",
    );
    expect(watchers.rows.map((row) => row.member_id)).toEqual(["member-keep"]);
    await db.close();
  });
});
