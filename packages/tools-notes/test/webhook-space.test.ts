import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runAcrossSpaces, runMigrations, type DbClient } from "@open-mcp/core";
import {
  NOTES_MIGRATIONS,
  NotesStore,
  signWebhookBody,
  verifyWebhookSignature,
  verifyWebhookSignatureHeaders,
} from "../src/index.js";

type Captured = {
  path: string;
  headers: IncomingMessage["headers"];
  raw: string;
  body: Record<string, unknown>;
};

async function withHookServer(
  handler: (port: number, received: Captured[], setStatus: (code: number) => void) => Promise<void>,
  delayMs = 0,
) {
  const received: Captured[] = [];
  let statusCode = 200;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const finish = () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        received.push({
          path: req.url ?? "/",
          headers: req.headers,
          raw,
          body: JSON.parse(raw || "{}") as Record<string, unknown>,
        });
        res.writeHead(statusCode, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: statusCode < 400 }));
      };
      if (delayMs > 0) setTimeout(finish, delayMs);
      else finish();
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

async function ensureSpacesTable(db: DbClient): Promise<void> {
  await db.exec(`
    create table if not exists spaces (
      id text primary key,
      name text not null,
      slug text not null unique,
      version integer not null default 1,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    insert into spaces (id, name, slug)
    values ('spc_default', 'Default', 'default')
    on conflict (id) do nothing;
  `);
}

describe("Board webhook Space payload, signatures, and queues", () => {
  let db: DbClient;
  let store: NotesStore;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    await ensureSpacesTable(db);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
      publicUrl: "https://board.example",
      startQueueWorker: false,
      webhookRetry: { maxAttempts: 2, retryBaseMs: 1, maxAgeMs: 60_000 },
    });
  });

  afterAll(async () => {
    await store.close();
    await db.close();
  });

  it("adds space_id, slug, and record_url to the signed payload", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.ensureOwnerMember({ name: "Owner", handle: "owner-space" });
      const member = await store.createMember({
        name: "Space Bot",
        handle: "space-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/space`,
      });
      expect(member.hasWebhookSigningSecret).toBe(true);
      const note = await store.createNote({
        title: "Space payload card",
        kind: "task",
        assignedToId: member.id,
        actorId: owner.id,
      });
      await store.flushNotifications();
      const hit = received.find((item) => item.body.record && (item.body.record as { id?: string }).id === note.id) ?? received[0];
      expect(hit.body.space_id).toBe("spc_default");
      expect(hit.body.slug).toBe("default");
      expect(hit.body.record_url).toBe(`https://board.example#/work/record/${note.id}?space=default`);
      const timestamp = String(hit.headers["x-open-mcp-timestamp"] ?? "");
      const signature = String(hit.headers["x-open-mcp-signature"] ?? "");
      expect(signature.startsWith("sha256=")).toBe(true);
      expect(timestamp).toMatch(/^\d+$/);
    });
  });

  it("sends dual sha256 signatures during rotation and receivers can accept either", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.ensureOwnerMember({ name: "Owner", handle: "owner-rotate" });
      const member = await store.createMember({
        name: "Rotate Bot",
        handle: "rotate-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/rotate`,
        webhookSigningSecret: "old-secret",
      });
      const first = await store.getDecryptedMemberSecret(member.id);
      expect(first?.signingSecret).toBe("old-secret");
      await store.updateMember(member.id, { generateSigningSecret: true });
      const rotated = await store.getDecryptedMemberSecret(member.id);
      const newSecret = rotated?.signingSecret ?? "";
      expect(newSecret).toBeTruthy();
      expect(newSecret).not.toBe("old-secret");

      await store.createNote({
        title: "Rotated card",
        kind: "task",
        assignedToId: member.id,
        actorId: owner.id,
      });
      await store.flushNotifications();
      const hit = received[received.length - 1];
      const timestamp = String(hit.headers["x-open-mcp-timestamp"] ?? "");
      const current = String(hit.headers["x-open-mcp-signature"] ?? "");
      const previous = String(hit.headers["x-open-mcp-signature-previous"] ?? "");
      expect(current).toBe(signWebhookBody(newSecret, timestamp, hit.raw));
      expect(previous).toBe(signWebhookBody("old-secret", timestamp, hit.raw));
      expect(previous.startsWith("sha256=")).toBe(true);
      expect(
        verifyWebhookSignature({
          secret: newSecret,
          timestamp,
          rawBody: hit.raw,
          signature: current,
        }),
      ).toBe(true);
      expect(
        verifyWebhookSignatureHeaders({
          secrets: ["old-secret"],
          timestamp,
          rawBody: hit.raw,
          signature: current,
          previousSignature: previous,
        }),
      ).toBe(true);
      expect(
        verifyWebhookSignatureHeaders({
          secrets: [newSecret],
          timestamp,
          rawBody: hit.raw,
          signature: current,
        }),
      ).toBe(true);
    });
  });

  it("stops sending X-Open-MCP-Signature-Previous after the 24h overlap ends", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.ensureOwnerMember({ name: "Owner", handle: "owner-overlap" });
      const member = await store.createMember({
        name: "Overlap Bot",
        handle: "overlap-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/overlap`,
        webhookSigningSecret: "overlap-old",
      });
      await store.updateMember(member.id, { generateSigningSecret: true });
      await db.query(
        "update directory_members set webhook_signing_rotated_at = now() - interval '25 hours' where id = $1",
        [member.id],
      );
      await store.createNote({
        title: "Overlap ended",
        kind: "task",
        assignedToId: member.id,
        actorId: owner.id,
      });
      await store.flushNotifications();
      const hit = received[received.length - 1];
      expect(hit.headers["x-open-mcp-signature"]).toBeTruthy();
      expect(hit.headers["x-open-mcp-signature-previous"]).toBeUndefined();
      const row = await db.query<{ webhook_signing_secret_previous_encrypted: string }>(
        "select webhook_signing_secret_previous_encrypted from directory_members where id = $1",
        [member.id],
      );
      expect(row.rows[0]?.webhook_signing_secret_previous_encrypted ?? "").toBe("");
    });
  });

  it("marks a Space mismatch dead with reason space_mismatch", async () => {
    await db.query(
      `insert into spaces (id, name, slug) values ('spc_work', 'Work', 'work') on conflict (id) do nothing`,
    );
    const member = await store.createMember({
      name: "Mismatch Bot",
      handle: "mismatch-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/mismatch",
    });
    await db.query(
      `insert into webhook_deliveries
         (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
          attempt_count, ok, status, route, next_attempt_at, space_id)
       values ('del-mismatch', 'evt-mismatch', 'member', $1, $2, $3, 'assigned', '', '{}', 0, false, 'pending', 'assignee', now(), 'spc_work')`,
      [member.id, member.name, member.webhookUrl],
    );
    await store.processDelivery("del-mismatch", { force: true });
    const delivery = await runAcrossSpaces(() => store.getDelivery("del-mismatch"));
    expect(delivery?.status).toBe("dead");
    expect(delivery?.deadReason).toBe("space_mismatch");
  });

  it("cancels queued deliveries when a hook is disabled", async () => {
    const member = await store.createMember({
      name: "Disable Bot",
      handle: "disable-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/disable",
    });
    await db.query(
      `insert into webhook_deliveries
         (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
          attempt_count, ok, status, route, next_attempt_at, space_id)
       values
         ('del-disable-pending', 'evt-d1', 'member', $1, $2, $3, 'assigned', '', '{}', 0, false, 'pending', 'assignee', now(), 'spc_default'),
         ('del-disable-retry', 'evt-d2', 'member', $1, $2, $3, 'assigned', '', '{}', 1, false, 'retrying', 'assignee', now(), 'spc_default')`,
      [member.id, member.name, member.webhookUrl],
    );
    await store.updateMember(member.id, { webhookEnabled: false });
    const pending = await store.getDelivery("del-disable-pending");
    const retrying = await store.getDelivery("del-disable-retry");
    expect(pending?.status).toBe("dead");
    expect(retrying?.status).toBe("dead");
    expect(pending?.deadReason).toBe("hook_disabled");
  });

  it("marks a delivery dead when its destination is missing or disabled", async () => {
    const member = await store.createMember({
      name: "Gone Bot",
      handle: "gone-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/gone",
    });
    await store.updateMember(member.id, { webhookEnabled: false });
    await db.query(
      `insert into webhook_deliveries
         (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
          attempt_count, ok, status, route, next_attempt_at, space_id)
       values ('del-disabled-dest', 'evt-gone', 'member', $1, $2, $3, 'assigned', '', '{}', 0, false, 'pending', 'assignee', now(), 'spc_default')`,
      [member.id, member.name, member.webhookUrl],
    );
    await store.processDelivery("del-disabled-dest", { force: true });
    const disabled = await store.getDelivery("del-disabled-dest");
    expect(disabled?.status).toBe("dead");
    expect(disabled?.deadReason).toBe("destination_unavailable");

    await db.query(
      `insert into webhook_deliveries
         (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
          attempt_count, ok, status, route, next_attempt_at, space_id)
       values ('del-missing-dest', 'evt-missing', 'member', 'missing-member', 'Missing', 'http://127.0.0.1:9/missing', 'assigned', '', '{}', 0, false, 'pending', 'assignee', now(), 'spc_default')`,
    );
    await store.processDelivery("del-missing-dest", { force: true });
    const missing = await store.getDelivery("del-missing-dest");
    expect(missing?.status).toBe("dead");
    expect(missing?.deadReason).toBe("destination_unavailable");
  });

  it("suppresses per-record webhooks during import and emits one import.completed event", async () => {
    await withHookServer(async (port, received) => {
      await store.saveHook({
        name: "Import audit",
        url: `http://127.0.0.1:${port}/import`,
      });
      received.length = 0;
      const result = await store.importBoard([
        { id: "imp-1", title: "Imported one", updatedAt: new Date().toISOString() },
        { id: "imp-2", title: "Imported two", updatedAt: new Date().toISOString() },
      ]);
      await store.flushNotifications();
      expect(result.imported).toBe(2);
      const recordEvents = received.filter((item) => item.body.id === "imp-1" || item.body.id === "imp-2");
      expect(recordEvents).toHaveLength(0);
      const completed = received.filter((item) => item.body.event === "import.completed");
      expect(completed).toHaveLength(1);
      expect(completed[0]?.body.space_id).toBe("spc_default");
    });
  });

  it("emits one restore.completed event after restore", async () => {
    await withHookServer(async (port, received) => {
      await store.saveHook({
        name: "Restore audit",
        url: `http://127.0.0.1:${port}/restore`,
      });
      received.length = 0;
      await store.afterBackupRestore();
      await store.flushNotifications();
      const completed = received.filter((item) => item.body.event === "restore.completed");
      expect(completed.length).toBeGreaterThan(0);
      expect(completed[0]?.body.space_id).toBe("spc_default");
    });
  });

  it("disables a hook when label delete removes its last include or exclude", async () => {
    const member = await store.createMember({
      name: "Filter Bot",
      handle: "filter-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/filter",
      webhookLabels: ["urgent"],
    });
    const result = await store.deleteLabel("urgent");
    expect(result.disabledHooks).toContain(member.id);
    expect(result.warning).toMatch(/turned off/);
    const updated = await store.getMemberById(member.id);
    expect(updated?.webhookEnabled).toBe(false);
  });

  it("takes one due delivery from each Space in turn", async () => {
    await db.query(
      `insert into spaces (id, name, slug) values ('spc_alpha', 'Alpha', 'alpha'), ('spc_beta', 'Beta', 'beta')
       on conflict (id) do nothing`,
    );
    await withHookServer(async (port) => {
      const alpha = await store.saveHook({
        name: "Alpha hook",
        url: `http://127.0.0.1:${port}/alpha`,
      });
      const beta = await store.saveHook({
        name: "Beta hook",
        url: `http://127.0.0.1:${port}/beta`,
      });
      await db.query("update note_hooks set space_id = 'spc_alpha' where id = $1", [alpha.id]);
      await db.query("update note_hooks set space_id = 'spc_beta' where id = $1", [beta.id]);
      for (let i = 0; i < 4; i++) {
        await db.query(
          `insert into webhook_deliveries
             (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
              attempt_count, ok, status, route, next_attempt_at, space_id, created_at)
           values ($1, $2, 'global', $3, 'Alpha hook', $4, 'updated', '', '{}', 0, false, 'pending', 'global', now(), 'spc_alpha', now() + ($5 || ' milliseconds')::interval)`,
          [`fair-a-${i}`, `evt-a-${i}`, alpha.id, alpha.url, String(i)],
        );
      }
      await db.query(
        `insert into webhook_deliveries
           (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
            attempt_count, ok, status, route, next_attempt_at, space_id)
         values ('fair-b-0', 'evt-b-0', 'global', $1, 'Beta hook', $2, 'updated', '', '{}', 0, false, 'pending', 'global', now(), 'spc_beta')`,
        [beta.id, beta.url],
      );
      await store.processDueDeliveries();
      const betaDelivery = await runAcrossSpaces(() => store.getDelivery("fair-b-0"));
      const alpha0 = await runAcrossSpaces(() => store.getDelivery("fair-a-0"));
      expect(alpha0?.status).toBe("delivered");
      expect(betaDelivery?.status).toBe("delivered");
    }, 20);
  });

  it("limits the env firehose to the default Space", async () => {
    await db.query(
      `insert into spaces (id, name, slug) values ('spc_other', 'Other', 'other') on conflict (id) do nothing`,
    );
    const firehose = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
      publicUrl: "https://board.example",
      globalWebhookUrl: "http://127.0.0.1:9/firehose",
      startQueueWorker: false,
    });
    try {
      await db.query(
        `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, claimed_by, space_id)
         values ('note-other', 'Other space card', '', 'Inbox', 'Notes', '', '', 'task', '', 'open', '', 'spc_other')`,
      );
      await firehose.notifyNoteChange({
        id: "note-other",
        event: "created",
        title: "Other space card",
        status: "open",
        for: "",
        project: "Inbox",
      });
      const deliveries = await db.query<{ id: string }>(
        "select id from webhook_deliveries where record_id = $1 and target_id = $2",
        ["note-other", "env"],
      );
      expect(deliveries.rows).toHaveLength(0);
    } finally {
      await firehose.close();
    }
  });

  it("keeps the current receiver signature format during overlap", () => {
    const secret = "current-secret";
    const timestamp = "1700000000";
    const rawBody = '{"space_id":"spc_default"}';
    const signature = signWebhookBody(secret, timestamp, rawBody);
    const digest = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
    expect(signature).toBe(`sha256=${digest}`);
    expect(
      verifyWebhookSignature({
        secret,
        timestamp,
        rawBody,
        signature,
        nowSec: 1700000000,
      }),
    ).toBe(true);
  });
});
