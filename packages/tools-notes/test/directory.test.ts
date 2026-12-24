import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

type Captured = {
  path: string;
  auth: string | undefined;
  body: Record<string, unknown>;
};

async function withHookServer(handler: (port: number, received: Captured[]) => Promise<void>) {
  const received: Captured[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      received.push({
        path: req.url ?? "/",
        auth: req.headers.authorization,
        body: JSON.parse(raw) as Record<string, unknown>,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await handler(port, received);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("directory, ownership, and webhook routing", () => {
  let db: DbClient;
  let store: NotesStore;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("seeds a human owner idempotently on first run", async () => {
    const first = await store.ensureOwnerMember({ name: "Roob", handle: "roob", role: "Owner" });
    const second = await store.ensureOwnerMember({ name: "Roob", handle: "roob" });
    expect(first.id).toBe(second.id);
    expect(first.kind).toBe("user");
    expect(first.handle).toBe("roob");
    expect(first).not.toHaveProperty("webhookSecret");
    expect(first).not.toHaveProperty("webhookSecretEncrypted");
    expect(first.hasWebhookSecret).toBe(false);
  });

  it("creates Directory members, encrypts secrets, and never returns plaintext", async () => {
    const member = await store.createMember({
      name: "Alfred",
      handle: "alfred",
      kind: "bot",
      role: "Chief of Staff",
      webhookUrl: "http://127.0.0.1:9/alfred",
      webhookSecret: "super-secret-bearer",
    });
    expect(member.hasWebhookSecret).toBe(true);
    expect(member).not.toHaveProperty("webhookSecret");
    expect(JSON.stringify(member)).not.toContain("super-secret-bearer");

    const listed = await store.listMembers();
    expect(JSON.stringify(listed)).not.toContain("super-secret-bearer");

    const decrypted = await store.getDecryptedMemberSecret(member.id);
    expect(decrypted?.secret).toBe("super-secret-bearer");

    const row = await db.query<{ webhook_secret_encrypted: string }>(
      "select webhook_secret_encrypted from directory_members where id = $1",
      [member.id],
    );
    expect(row.rows[0].webhook_secret_encrypted.startsWith("v1.")).toBe(true);
    expect(row.rows[0].webhook_secret_encrypted).not.toContain("super-secret-bearer");
  });

  it("sends a test ping with Bearer secret and JSON payload", async () => {
    await withHookServer(async (port, received) => {
      const member = await store.createMember({
        name: "Ping Bot",
        handle: "ping-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/ping`,
        webhookSecret: "ping-secret",
        upsert: true,
      });
      const result = await store.testMemberWebhook(member.id);
      expect(result.ok).toBe(true);
      expect(result.status).toBe(200);
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      expect(received).toHaveLength(1);
      expect(received[0].auth).toBe("Bearer ping-secret");
      expect(received[0].body.event).toBe("test");
      expect(received[0].body.test).toBe(true);
      expect(JSON.stringify(received[0].body)).not.toContain("ping-secret");
    });
  });

  it("upgrades an existing database without losing records and keeps group optional", async () => {
    const legacy = await createDbClient({ pgliteDataDir: "memory://" });
    try {
      await runMigrations(legacy, [...CORE_MIGRATIONS, NOTES_MIGRATIONS[0], NOTES_MIGRATIONS[1]]);
      await legacy.query(
        `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by)
         values ('legacy-1', 'Legacy card', 'Keep me', 'Inbox', 'Handoff', 'Agent Alpha', 'handoff', 'handoff', 'Backend Team', 'open', 'high', 'Backend Team')`,
      );
      await runMigrations(legacy, NOTES_MIGRATIONS);
      const upgraded = new NotesStore(legacy, { hookSecret: "unit-test-secret-encryption-key-2026" });
      const note = await upgraded.getNoteById("legacy-1");
      expect(note?.title).toBe("Legacy card");
      expect(note?.audience).toBe("Backend Team");
      expect(note?.claimedBy).toBe("Backend Team");
      expect(note?.callerId).toBe("");
      expect(note?.assignedToId).toBe("");
      expect(note?.watchList).toEqual([]);

      const owner = await upgraded.ensureOwnerMember({ name: "Roob", handle: "roob" });
      const bot = await upgraded.createMember({ name: "Alfred", handle: "alfred", kind: "bot", upsert: true });
      const created = await upgraded.createNote({
        title: "Direct handoff",
        body: "No group needed",
        kind: "handoff",
        assignedToId: bot.id,
        callerId: owner.id,
        actorId: owner.id,
      });
      expect(created.audience).toBe("");
      expect(created.assignedToId).toBe(bot.id);
      expect(created.callerId).toBe(owner.id);
    } finally {
      await legacy.close();
    }
  });

  it("routes create/assign/reopen to Assigned To and status/comments to Caller + Watch List", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.createMember({
        name: "Casey",
        handle: "casey",
        kind: "user",
        webhookUrl: `http://127.0.0.1:${port}/casey`,
        webhookSecret: "casey-secret",
        upsert: true,
      });
      const bot = await store.createMember({
        name: "Builder",
        handle: "builder",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/builder`,
        webhookSecret: "builder-secret",
        upsert: true,
      });
      const watcher = await store.createMember({
        name: "Watcher",
        handle: "watcher",
        kind: "user",
        webhookUrl: `http://127.0.0.1:${port}/watcher`,
        webhookSecret: "watcher-secret",
        upsert: true,
      });

      const note = await store.createNote({
        title: "Route me",
        body: "Please take this",
        kind: "handoff",
        callerId: owner.id,
        assignedToId: bot.id,
        watchList: [watcher.id, owner.id],
        actorId: owner.id,
      });
      await store.flushNotifications();
      expect(received.some((item) => item.path === "/builder" && item.body.event === "created")).toBe(true);
      expect(received.some((item) => item.path === "/casey")).toBe(false);

      received.length = 0;
      await store.updateNote(note.id, { assignedToId: watcher.id, actorId: owner.id });
      await store.flushNotifications();
      expect(received.some((item) => item.path === "/watcher" && item.body.event === "reassigned")).toBe(true);

      received.length = 0;
      await store.updateNote(note.id, { assignedToId: bot.id, actorId: owner.id });
      await store.flushNotifications();

      received.length = 0;
      await store.updateNote(note.id, { status: "done", actorId: bot.id });
      await store.flushNotifications();
      const closePaths = received.filter((item) => item.body.event === "closed").map((item) => item.path).sort();
      expect(closePaths).toEqual(["/casey", "/watcher"]);
      expect(received.filter((item) => item.path === "/casey")).toHaveLength(1);

      received.length = 0;
      await store.updateNote(note.id, { status: "open", actorId: owner.id });
      await store.flushNotifications();
      expect(received.some((item) => item.path === "/builder" && item.body.event === "reopened")).toBe(true);

      received.length = 0;
      await store.updateNote(note.id, { status: "blocked", actorId: bot.id });
      await store.flushNotifications();
      expect(received.some((item) => item.path === "/casey" && item.body.event === "blocked")).toBe(true);
      expect(received.some((item) => item.path === "/builder")).toBe(false);

      received.length = 0;
      await store.appendToNote(note.id, "Work note from owner", { actorId: owner.id });
      await store.flushNotifications();
      expect(received.some((item) => item.path === "/watcher" && (item.body.event === "comment" || item.body.event === "work_note"))).toBe(true);
      expect(received.some((item) => item.path === "/casey")).toBe(false);
    });
  });

  it("never webhooks the acting member for their own action", async () => {
    await withHookServer(async (port, received) => {
      const bot = await store.createMember({
        name: "Solo Bot",
        handle: "solo-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/solo`,
        webhookSecret: "solo-secret",
        upsert: true,
      });
      await store.createNote({
        title: "Self assigned",
        body: "I took this myself",
        kind: "task",
        assignedToId: bot.id,
        callerId: bot.id,
        actorId: bot.id,
      });
      await store.flushNotifications();
      expect(received.filter((item) => item.path === "/solo")).toHaveLength(0);
    });
  });

  it("keeps the global webhook working as an optional firehose", async () => {
    await withHookServer(async (port, received) => {
      await store.saveHook({
        name: "Firehose",
        url: `http://127.0.0.1:${port}/global`,
        bearer: "global-secret",
        environment: "all",
      });
      await store.notifyNoteChange({
        id: "firehose-1",
        event: "created",
        title: "Audit me",
        status: "open",
        for: "",
        project: "Inbox",
      });
      const hit = received.find((item) => item.path === "/global");
      expect(hit?.auth).toBe("Bearer global-secret");
      expect(hit?.body.title).toBe("Audit me");
    });
  });
});
