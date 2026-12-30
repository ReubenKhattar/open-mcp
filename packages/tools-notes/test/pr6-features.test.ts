import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore, createNotesToolModule } from "../src/index.js";

describe("PR6 dependencies, due dates, bulk, and escalation", () => {
  let db: DbClient;
  let store: NotesStore;
  const changes: { type: string; recordId?: string }[] = [];

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
      webhookRetry: { maxAttempts: 2, retryBaseMs: 1 },
      onChange: (event) => changes.push({ type: event.type, recordId: event.recordId }),
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("upgrades existing databases without data loss", async () => {
    const legacy = await createDbClient({ pgliteDataDir: "memory://" });
    try {
      await runMigrations(legacy, [...CORE_MIGRATIONS, NOTES_MIGRATIONS[0], NOTES_MIGRATIONS[1], NOTES_MIGRATIONS[2], NOTES_MIGRATIONS[3]]);
      await legacy.query(
        `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by)
         values ('legacy-pr6', 'Keep me', 'Body', 'Inbox', 'Notes', 'legacy', '', 'task', '', 'open', 'normal', '')`,
      );
      await runMigrations(legacy, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
      const upgraded = new NotesStore(legacy, { hookSecret: "unit-test-secret-encryption-key-2026" });
      const note = await upgraded.getNoteById("legacy-pr6");
      expect(note?.title).toBe("Keep me");
      expect(note?.parentId).toBe("");
      expect(note?.dueAt).toBe("");
      expect(note?.blockedBy).toEqual([]);
    } finally {
      await legacy.close();
    }
  });

  it("supports parent/subtasks, blocked_by, related_to, and cycle prevention", async () => {
    const parent = await store.createNote({ title: "Parent epic", kind: "task", status: "open" });
    const child = await store.createNote({ title: "Child task", kind: "task", status: "open", parentId: parent.id });
    expect(child.parentId).toBe(parent.id);
    const subtasks = await store.listSubtasks(parent.id);
    expect(subtasks.map((item) => item.id)).toContain(child.id);

    const blocker = await store.createNote({ title: "Blocker", kind: "task", status: "open" });
    const blocked = await store.createNote({ title: "Blocked work", kind: "task", status: "open", blockedBy: [blocker.id] });
    expect(blocked.blockedBy.map((item) => item.id)).toContain(blocker.id);
    expect(blocked.openBlockerCount).toBe(1);

    await expect(store.linkRecords(blocker.id, blocker.id, "blocked_by")).rejects.toThrow(/itself/);
    await expect(store.linkRecords(blocker.id, blocked.id, "blocked_by")).rejects.toThrow(/cycle/);

    const related = await store.createNote({ title: "Related item", kind: "note" });
    await store.linkRecords(blocked.id, related.id, "related_to");
    const listed = await store.listRecordLinks(blocked.id);
    expect(listed.relatedTo.map((item) => item.id)).toContain(related.id);

    await store.updateNote(blocker.id, { status: "done" });
    const activity = await store.listActivity(blocked.id);
    expect(activity.some((item) => item.kind === "blocker_resolved")).toBe(true);
    expect(activity.some((item) => item.kind === "unblocked")).toBe(true);

    await store.unlinkRecords(blocked.id, related.id, "related_to");
    const after = await store.getNoteById(blocked.id);
    expect(after?.relatedTo).toEqual([]);
    expect(changes.some((event) => event.type === "board")).toBe(true);
  });

  it("stores due/SLA, escalates once, and bulk-updates records", async () => {
    const received: Record<string, unknown>[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>);
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const bot = await store.createMember({
        name: "SLA Bot",
        handle: "sla-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/sla`,
        webhookSecret: "sla-secret",
        upsert: true,
      });
      const overdue = await store.createNote({
        title: "Past due",
        kind: "task",
        status: "open",
        assignedToId: bot.id,
        dueAt: "2020-01-01T00:00:00.000Z",
        slaAt: "2020-01-02T00:00:00.000Z",
      });
      expect(overdue.dueAt).toContain("2020-01-01");

      const first = await store.sweepOverdue(new Date("2026-01-01T00:00:00.000Z"));
      expect(first.recordIds).toContain(overdue.id);
      await store.flushNotifications();
      expect(received.some((item) => item.event === "escalated")).toBe(true);
      const second = await store.sweepOverdue(new Date("2026-01-01T00:00:00.000Z"));
      expect(second.recordIds).not.toContain(overdue.id);

      const a = await store.createNote({ title: "Bulk A", kind: "task", status: "open" });
      const b = await store.createNote({ title: "Bulk B", kind: "task", status: "open" });
      const assigned = await store.bulkUpdate([a.id, b.id], { assignedToId: bot.id, status: "claimed" });
      expect(assigned.every((note) => note.assignedToId === bot.id && note.status === "claimed")).toBe(true);
      const archived = await store.bulkUpdate([a.id], { archive: true });
      expect(archived[0]?.trashedAt).toBeTruthy();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("exposes MCP tools for links and overdue sweep", async () => {
    const module = createNotesToolModule(store);
    const byName = Object.fromEntries(module.tools.map((tool) => [tool.name, tool]));
    const parent = await store.createNote({ title: "MCP parent", kind: "task", status: "open" });
    const child = await store.createNote({ title: "MCP child", kind: "task", status: "open" });
    const ctx = { identity: { kind: "api_key" as const, id: "k", label: "tester" } };
    await byName.link_records.handler({ from_id: child.id, to_id: parent.id, kind: "blocked_by", expected_version: (await store.getNoteById(child.id))?.version }, ctx);
    const listed = await byName.list_record_links.handler({ id: child.id }, ctx);
    expect(listed.text).toContain(parent.id);
    await byName.update_note.handler({ id: child.id, parent_id: parent.id, expected_version: (await store.getNoteById(child.id))?.version }, ctx);
    const subtasks = await byName.list_subtasks.handler({ id: parent.id }, ctx);
    expect(subtasks.text).toContain("MCP child");
  });
});
