import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiKeyStore, CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore, createNotesToolModule } from "../src/index.js";

type Captured = { path: string; auth: string | undefined; body: Record<string, unknown>; status?: number };

async function withHookServer(
  handler: (port: number, received: Captured[], setStatus: (code: number) => void) => Promise<void>,
) {
  const received: Captured[] = [];
  let statusCode = 200;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        path: req.url ?? "/",
        auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>,
        status: statusCode,
      });
      res.writeHead(statusCode, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: statusCode < 400 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await handler(port, received, (code) => {
      statusCode = code;
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("PR5 delivery log, activity, rosters, and ergonomic tools", () => {
  let db: DbClient;
  let store: NotesStore;
  let keys: ApiKeyStore;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
      webhookRetry: { maxAttempts: 3, retryBaseMs: 1 },
    });
    keys = new ApiKeyStore(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("upgrades existing databases without data loss and keeps unbound keys working", async () => {
    const legacy = await createDbClient({ pgliteDataDir: "memory://" });
    try {
      await runMigrations(legacy, [CORE_MIGRATIONS[0], CORE_MIGRATIONS[1], NOTES_MIGRATIONS[0], NOTES_MIGRATIONS[1], NOTES_MIGRATIONS[2]]);
      const { sha256Hex } = await import("@open-mcp/core");
      const token = "omcp_legacy_upgrade_token_value";
      await legacy.query(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
         values ('legacy-key', 'legacy-bot', 'keep me', $1, 'omcp_legacy', 'active', 'test')`,
        [sha256Hex(token)],
      );
      await legacy.query(
        `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by)
         values ('legacy-pr5', 'Keep activity', 'Body', 'Inbox', 'Notes', 'legacy', '', 'task', '', 'open', 'normal', '')`,
      );
      await runMigrations(legacy, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
      const legacyKeys = new ApiKeyStore(legacy);
      const verified = await legacyKeys.verifyToken(token);
      expect(verified?.label).toBe("legacy-bot");
      expect(verified?.memberId).toBeNull();
      const upgraded = new NotesStore(legacy, { hookSecret: "unit-test-secret-encryption-key-2026" });
      const note = await upgraded.getNoteById("legacy-pr5");
      expect(note?.title).toBe("Keep activity");
      const activity = await upgraded.listActivity("legacy-pr5");
      expect(activity[0]?.kind).toBe("created");
      expect(activity[0]?.metadata.legacy).toBe(true);
    } finally {
      await legacy.close();
    }
  });

  it("persists webhook deliveries, retries 5xx, skips 4xx, and never stores secrets", async () => {
    await withHookServer(async (port, received, setStatus) => {
      const member = await store.createMember({
        name: "Retry Bot",
        handle: "retry-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/retry`,
        webhookSecret: "retry-secret-value",
        upsert: true,
      });

      setStatus(500);
      const failed = await store.testMemberWebhook(member.id);
      expect(failed.ok).toBe(false);
      expect(received.length).toBe(3);
      const deliveries = await store.listDeliveries({ targetId: member.id, event: "test" });
      expect(deliveries[0]?.attemptCount).toBe(3);
      expect(deliveries[0]?.ok).toBe(false);
      expect(JSON.stringify(deliveries)).not.toContain("retry-secret-value");
      expect(deliveries[0]?.payloadJson).not.toMatch(/authorization/i);
      expect(deliveries[0]?.payloadJson).not.toContain("Bearer");

      received.length = 0;
      setStatus(400);
      const clientErr = await store.testMemberWebhook(member.id);
      expect(clientErr.ok).toBe(false);
      expect(received.length).toBe(1);

      setStatus(200);
      const retried = await store.retryDelivery(deliveries[0]!.id);
      expect(retried.ok).toBe(true);
      expect(retried.attemptCount).toBe(4);
    });
  });

  it("retries network errors with bounded backoff", async () => {
    const member = await store.createMember({
      name: "Offline Bot",
      handle: "offline-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/offline",
      webhookSecret: "offline-secret",
      upsert: true,
    });
    const result = await store.testMemberWebhook(member.id);
    expect(result.ok).toBe(false);
    const deliveries = await store.listDeliveries({ targetId: member.id });
    expect(deliveries[0]?.attemptCount).toBe(3);
    expect(JSON.stringify(deliveries)).not.toContain("offline-secret");
  });

  it("records structured activity for comments and field changes", async () => {
    const owner = await store.ensureOwnerMember({ name: "Roob", handle: "roob" });
    const bot = await store.createMember({ name: "Alfred", handle: "alfred-activity", kind: "bot", upsert: true });
    const note = await store.createNote({
      title: "Timeline card",
      body: "Start",
      kind: "task",
      assignedToId: bot.id,
      callerId: owner.id,
      actorId: owner.id,
    });
    await store.updateNote(note.id, { priority: "high", actorId: owner.id });
    await store.updateNote(note.id, { status: "claimed", actorId: bot.id });
    await store.appendToNote(note.id, "Investigating root cause", { actorId: bot.id });
    await store.addWatcher(note.id, owner.handle, { actorId: owner.id });
    const activity = await store.listActivity(note.id);
    const kinds = activity.map((item) => item.kind);
    expect(kinds).toContain("created");
    expect(kinds).toContain("priority_changed");
    expect(kinds).toContain("status_changed");
    expect(kinds).toContain("comment");
    expect(kinds).toContain("watcher_changed");
    expect(activity.some((item) => item.actorHandle === "alfred-activity")).toBe(true);
  });

  it("manages group rosters and fans out member webhooks with dedupe and loop guard", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.createMember({
        name: "Casey Roster",
        handle: "casey-roster",
        kind: "user",
        webhookUrl: `http://127.0.0.1:${port}/casey`,
        webhookSecret: "casey-secret",
        upsert: true,
      });
      const bot = await store.createMember({
        name: "Builder Roster",
        handle: "builder-roster",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/builder`,
        webhookSecret: "builder-secret",
        upsert: true,
      });
      const group = await store.createGroup({ name: "Platform Roster" });
      await store.addGroupMember(group.id, owner.id, group.version);
      const afterOwner = (await store.listGroups()).find((item) => item.id === group.id)!;
      await store.addGroupMember(group.id, bot.id, afterOwner.version);
      const roster = await store.listGroupMembers(group.id);
      expect(roster.map((m) => m.handle).sort()).toEqual(["builder-roster", "casey-roster"]);

      const note = await store.createNote({
        title: "Group fan-out",
        body: "Notify roster",
        kind: "handoff",
        audience: group.name,
        assignedToId: bot.id,
        callerId: owner.id,
        actorId: owner.id,
      });
      await store.flushNotifications();
      const createdPaths = received.filter((item) => item.body.event === "created").map((item) => item.path).sort();
      expect(createdPaths).toEqual(["/builder"]);
      expect(received.some((item) => item.path === "/casey")).toBe(false);

      const beforeRemove = (await store.listGroups()).find((item) => item.id === group.id)!;
      await store.removeGroupMember(group.id, owner.id, beforeRemove.version);
      expect((await store.listGroupMembers(group.id)).map((m) => m.handle)).toEqual(["builder-roster"]);
      expect(note.groupId).toBe(group.id);
    });
  });

  it("exposes ergonomic MCP tools and binds API keys to Directory members", async () => {
    const owner = await store.ensureOwnerMember({ name: "Roob", handle: "roob" });
    const bot = await store.createMember({ name: "Key Bot", handle: "key-bot", kind: "bot", upsert: true });
    const project = await store.createProject({ name: "Ops", description: "old" });
    const module = createNotesToolModule(store);
    const byName = Object.fromEntries(module.tools.map((tool) => [tool.name, tool]));
    expect(module.tools.length).toBe(67);

    const renamed = await byName.update_project.handler({ id: project.id, name: "Ops Desk", description: "new", expected_version: project.version }, { identity: { kind: "api_key", id: "k", label: "tester" } });
    expect(renamed.text).toContain("Ops Desk");

    const note = await store.createNote({
      title: "Watch me",
      body: "watchers",
      kind: "task",
      callerId: owner.id,
      actorId: owner.id,
    });
    await byName.add_watcher.handler({ id: note.id, member: bot.handle, expected_version: note.version }, { identity: { kind: "api_key", id: "k", label: "key-bot", memberId: bot.id } });
    const watched = await store.getNoteById(note.id);
    expect(watched?.watchList).toContain(bot.id);
    await byName.remove_watcher.handler({ id: note.id, member: bot.handle, expected_version: watched?.version }, { identity: { kind: "api_key", id: "k", label: "key-bot", memberId: bot.id } });
    expect((await store.getNoteById(note.id))?.watchList).not.toContain(bot.id);

    await byName.add_comment.handler(
      { id: note.id, comment: "Bound actor comment", expected_version: (await store.getNoteById(note.id))?.version },
      { identity: { kind: "api_key", id: "k", label: "unrelated-label", memberId: bot.id } },
    );
    const activity = await store.listActivity(note.id);
    expect(activity.some((item) => item.kind === "comment" && item.actorId === bot.id)).toBe(true);

    const createdKey = await keys.createKey({ label: "bound-bot", memberId: bot.id });
    expect(createdKey.key.memberId).toBe(bot.id);
    const verified = await keys.verifyToken(createdKey.token);
    expect(verified?.memberId).toBe(bot.id);

    const listed = await byName.list_activity.handler({ id: note.id }, { identity: { kind: "api_key", id: "k", label: "tester" } });
    expect(listed.text).toContain("comment");
    const hooks = await byName.list_global_webhooks.handler({}, { identity: { kind: "api_key", id: "k", label: "tester" } });
    expect(hooks.text).toMatch(/No global|has_bearer/);
  });

  it("does not webhook a bound actor for their own MCP mutation", async () => {
    await withHookServer(async (port, received) => {
      const bot = await store.createMember({
        name: "Bound Self",
        handle: "bound-self",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/self`,
        webhookSecret: "self-secret",
        upsert: true,
      });
      const module = createNotesToolModule(store);
      const leave = module.tools.find((tool) => tool.name === "leave_handoff")!;
      await leave.handler(
        { title: "Self serve", body: "I took this", assigned_to: bot.handle },
        { identity: { kind: "api_key", id: "k", label: "totally-different", memberId: bot.id } },
      );
      await store.flushNotifications();
      expect(received.filter((item) => item.path === "/self")).toHaveLength(0);
    });
  });
});
