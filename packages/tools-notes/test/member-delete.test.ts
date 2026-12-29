import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ApiKeyStore,
  CORE_MIGRATIONS,
  createDbClient,
  McpToolRegistry,
  runMigrations,
  type DbClient,
} from "@open-mcp/core";
import { createNotesToolModule, NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

describe("directory member removal", () => {
  let db: DbClient;
  let store: NotesStore;
  let keys: ApiKeyStore;
  let registry: McpToolRegistry;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
    });
    keys = new ApiKeyStore(db);
    registry = new McpToolRegistry();
    registry.register(createNotesToolModule(store));
  });

  afterAll(async () => {
    await db.close();
  });

  it("cascades webhook secrets, keys, deliveries, records, watch lists, and groups", async () => {
    const owner = await store.ensureOwnerMember({ name: "Roob", handle: "roob", role: "Owner" });
    const bot = await store.createMember({
      name: "Rakazo Local Alfred",
      handle: "rakazo-local-alfred",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/rakazo",
      webhookSecret: "bearer-secret",
      webhookSigningSecret: "signing-secret",
      webhookLabels: ["for:local-agent"],
    });
    const group = await store.createGroup({ name: "Local Runtime" });
    await store.addGroupMember(group.id, bot.id);
    const bound = await keys.createKey({ label: "rakazo-local-alfred", memberId: bot.id });
    const note = await store.createNote({
      title: "Assigned work",
      body: "keep me",
      kind: "handoff",
      callerId: bot.id,
      assignedToId: bot.id,
      watchList: [bot.id, owner.id],
      actorId: owner.id,
    });
    await db.query(
      `insert into webhook_deliveries
         (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
          attempt_count, ok, status, route, next_attempt_at)
       values
         ('pending-1', 'evt-1', 'member', $1, $2, $3, 'assigned', $4, '{}', 1, false, 'pending', 'assignee', now()),
         ('retry-1', 'evt-2', 'member', $1, $2, $3, 'assigned', $4, '{}', 2, false, 'retrying', 'assignee', now()),
         ('done-1', 'evt-3', 'member', $1, $2, $3, 'assigned', $4, '{}', 1, true, 'delivered', 'assignee', null)`,
      [bot.id, bot.name, bot.webhookUrl, note.id],
    );

    const preview = await store.previewDeleteMember(bot.handle);
    expect(preview?.boundKeys).toBe(1);
    expect(preview?.pendingDeliveries).toBe(2);
    expect(preview?.assignedRecords).toBe(1);
    expect(preview?.callerRecords).toBe(1);
    expect(preview?.watchListRecords).toBe(1);
    expect(preview?.groups).toBe(1);
    expect(preview?.hasWebhookSecret).toBe(true);
    expect(preview?.hasWebhookSigningSecret).toBe(true);

    const deleted = await store.deleteMember(bot.id, { revokeKeys: true, actor: { actorId: owner.id } });
    expect(deleted?.member.id).toBe(bot.id);
    expect(await store.getMemberById(bot.id)).toBeNull();

    const leftover = await db.query<{ webhook_url: string }>("select webhook_url from directory_members where id = $1", [bot.id]);
    expect(leftover.rows).toHaveLength(0);

    const keyRows = await keys.listKeys();
    const revoked = keyRows.find((key) => key.id === bound.key.id);
    expect(revoked?.status).toBe("revoked");
    expect(revoked?.memberId).toBeNull();

    const deliveries = await store.listDeliveries({ targetId: bot.id, limit: 20 });
    expect(deliveries.find((item) => item.id === "pending-1")?.status).toBe("dead");
    expect(deliveries.find((item) => item.id === "pending-1")?.deadReason).toBe("member_deleted");
    expect(deliveries.find((item) => item.id === "retry-1")?.deadReason).toBe("member_deleted");
    expect(deliveries.find((item) => item.id === "done-1")?.status).toBe("delivered");
    expect(deliveries.find((item) => item.id === "done-1")?.targetName).toContain("(deleted member)");

    const updated = await store.getNoteById(note.id);
    expect(updated?.assignedToId).toBe("");
    expect(updated?.claimedBy).toBe("");
    expect(updated?.watchList).toEqual([owner.id]);
    expect(updated?.callerId).toBe(bot.id);
    expect(updated?.caller?.name).toContain("(deleted member)");
    expect(updated?.caller?.name).toContain("Rakazo Local Alfred");

    const activity = await store.listActivity(note.id);
    expect(activity.some((item) => item.summary.includes("Unassigned because Directory member"))).toBe(true);
    expect(await store.listGroupMembers(group.id)).toEqual([]);
  });

  it("does not unassign a different member that shares a display name", async () => {
    const first = await store.createMember({ name: "Alex", handle: "alex-one", kind: "bot" });
    const second = await store.createMember({ name: "Alex", handle: "alex-two", kind: "user" });
    const owned = await store.createNote({
      title: "Owned by first Alex",
      body: "keep assignment",
      kind: "task",
      assignedToId: first.id,
      claimedBy: "alex-one",
    });
    const other = await store.createNote({
      title: "Owned by second Alex",
      body: "must stay assigned",
      kind: "task",
      assignedToId: second.id,
      claimedBy: "Alex",
    });
    const leftoverName = await store.createNote({
      title: "Name-only claim",
      body: "ambiguous",
      kind: "task",
    });
    await db.query("update board_notes set assigned_to_id = '', claimed_by = $2 where id = $1", [leftoverName.id, "Alex"]);
    await store.deleteMember(first.id, { revokeKeys: false });
    expect((await store.getNoteById(owned.id))?.assignedToId).toBe("");
    expect((await store.getNoteById(other.id))?.assignedToId).toBe(second.id);
    expect((await store.getNoteById(other.id))?.claimedBy).toBe("Alex");
    expect((await store.getNoteById(leftoverName.id))?.claimedBy).toBe("Alex");
  });

  it("keeps parallel writes consistent while a member delete transaction runs", async () => {
    const bot = await store.createMember({ name: "Parallel Bot", handle: "parallel-bot", kind: "bot" });
    const note = await store.createNote({
      title: "Parallel assignment",
      body: "race",
      kind: "task",
      assignedToId: bot.id,
    });
    const deleting = store.deleteMember(bot.id);
    const writing = store.createNote({ title: "Written during delete", body: "ok", kind: "note" });
    await Promise.all([deleting, writing]);
    expect(await store.getMemberById(bot.id)).toBeNull();
    expect((await store.getNoteById(note.id))?.assignedToId).toBe("");
    expect((await store.listAllNotes()).some((item) => item.title === "Written during delete")).toBe(true);
  });

  it("unbinds keys when revoke_keys is false and  returns null for unknown members", async () => {
    const bot = await store.createMember({ name: "Unbind Bot", handle: "unbind-bot", kind: "bot" });
    const bound = await keys.createKey({ label: "unbind-bot", memberId: bot.id });
    const deleted = await store.deleteMember("unbind-bot", { revokeKeys: false });
    expect(deleted?.revokeKeys).toBe(false);
    const key = (await keys.listKeys()).find((item) => item.id === bound.key.id);
    expect(key?.status).toBe("active");
    expect(key?.memberId).toBeNull();
    expect(await store.deleteMember("missing-member")).toBeNull();
    expect(await store.previewDeleteMember("missing-member")).toBeNull();
  });

  it("emits member.deleted to global hooks and supports MCP preview plus delete", async () => {
    const received: Record<string, unknown>[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>);
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      await store.saveHook({
        name: "Audit firehose",
        url: `http://127.0.0.1:${port}/global`,
        environment: "all",
      });
      const ctx = { identity: { kind: "api_key" as const, id: "k", label: "tester" } };
      const bot = await store.createMember({ name: "Hook Bot", handle: "hook-bot", kind: "bot" });
      const preview = await registry.callTool("preview_delete_directory_member", { handle: "hook-bot" }, ctx);
      expect(preview.text).toContain("Delete preview for Hook Bot");
      const removed = await registry.callTool("delete_directory_member", { id: bot.id, revoke_keys: true }, ctx);
      expect(removed.text).toContain("Deleted Directory member Hook Bot");
      await store.flushNotifications();
      expect(received.some((body) => body.event === "member.deleted")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
