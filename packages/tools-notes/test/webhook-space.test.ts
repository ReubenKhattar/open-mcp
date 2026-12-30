import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runAcrossSpaces, runMigrations, runWithSpace, type DbClient } from "@open-mcp/core";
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

  it("keeps a retrying delivery after a stale hook delete and cancels it on a matching delete", async () => {
    await withHookServer(async (port, received) => {
      const hook = await store.saveHook({ name: "Stale delete hook", url: `http://127.0.0.1:${port}/stale-delete` });
      await db.query(
        `insert into webhook_deliveries
           (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
            attempt_count, ok, status, route, next_attempt_at, space_id)
         values ('del-stale-retry', 'evt-stale', 'global', $1, $2, $3, 'updated', '', '{}', 1, false, 'retrying', 'global', now(), 'spc_default')`,
        [hook.id, hook.name, hook.url],
      );
      await store.saveHook({ id: hook.id, name: "Stale delete hook renamed", url: hook.url, expectedVersion: hook.version });
      await expect(store.deleteHook(hook.id, hook.version)).rejects.toMatchObject({ code: "version_conflict" });
      const still = (await store.listHooks()).find((item) => item.id === hook.id);
      expect(still).toBeTruthy();
      const retrying = await store.getDelivery("del-stale-retry");
      expect(retrying?.status).toBe("retrying");
      expect(retrying?.deadReason ?? "").not.toBe("hook_deleted");
      received.length = 0;
      await store.processDelivery("del-stale-retry", { force: true });
      expect(received.some((item) => item.path === "/stale-delete")).toBe(true);
      const delivered = await store.getDelivery("del-stale-retry");
      expect(delivered?.status).toBe("delivered");

      const current = (await store.listHooks()).find((item) => item.id === hook.id)!;
      await db.query(
        `insert into webhook_deliveries
           (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
            attempt_count, ok, status, route, next_attempt_at, space_id)
         values ('del-ok-pending', 'evt-ok', 'global', $1, $2, $3, 'updated', '', '{}', 0, false, 'pending', 'global', now(), 'spc_default')`,
        [current.id, current.name, current.url],
      );
      expect(await store.deleteHook(current.id, current.version)).toBe(true);
      const cancelled = await store.getDelivery("del-ok-pending");
      expect(cancelled?.status).toBe("dead");
      expect(cancelled?.deadReason).toBe("hook_deleted");
    });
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
      store.beginBackupRestore();
      await store.afterBackupRestore();
      store.endBackupRestore();
      await store.flushNotifications();
      const completed = received.filter((item) => item.body.event === "restore.completed");
      expect(completed).toHaveLength(1);
      expect(completed[0]?.body.space_id).toBe("spc_default");
      expect(completed[0]?.body.record_url).toBe("");
      expect(completed[0]?.body.record).toBeUndefined();
    });
  });

  it("emits restore.completed once per Space and keeps Space isolation", async () => {
    await db.query(`insert into spaces (id, name, slug) values ('spc_work', 'Work', 'work') on conflict (id) do nothing`);
    await withHookServer(async (port, received) => {
      await store.saveHook({ name: "Default restore", url: `http://127.0.0.1:${port}/default-restore` });
      await runWithSpace("spc_work", () => store.saveHook({ name: "Work restore", url: `http://127.0.0.1:${port}/work-restore` }));
      received.length = 0;
      store.beginBackupRestore();
      await store.afterBackupRestore("spc_default");
      await store.afterBackupRestore("spc_work");
      await store.afterBackupRestore("spc_default");
      store.endBackupRestore();
      await store.flushNotifications();
      const completed = received.filter((item) => item.body.event === "restore.completed");
      expect(completed.filter((item) => item.path === "/default-restore")).toHaveLength(1);
      expect(completed.filter((item) => item.path === "/work-restore")).toHaveLength(1);
      expect(completed.find((item) => item.path === "/default-restore")?.body.space_id).toBe("spc_default");
      expect(completed.find((item) => item.path === "/work-restore")?.body.space_id).toBe("spc_work");
    });
  });

  async function deleteRegisteredLabel(name: string) {
    const labels = await store.listLabels();
    const existing = labels.find((item) => item.name === name) ?? (await store.createLabel(name));
    await store.deleteLabel(name, existing.version);
  }

  it("disables a hook when label delete removes its last include or exclude", async () => {
    const member = await store.createMember({
      name: "Filter Bot",
      handle: "filter-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/filter",
      webhookLabels: ["urgent"],
    });
    await deleteRegisteredLabel("urgent");
    expect(store.lastLabelDeleteWarning).toMatch(/turned off/);
    const updated = await store.getMemberById(member.id);
    expect(updated?.webhookEnabled).toBe(false);
  });

  it("leaves a hook enabled when another filter label remains", async () => {
    const member = await store.createMember({
      name: "Two Label Bot",
      handle: "two-label-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/two-label",
      webhookLabels: ["keep-me", "drop-me"],
    });
    await deleteRegisteredLabel("drop-me");
    const updated = await store.getMemberById(member.id);
    expect(updated?.webhookEnabled).toBe(true);
    expect(updated?.webhookLabels).toEqual(["keep-me"]);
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

  it("delivers Space B before Space A's second retry", async () => {
    await db.query(
      `insert into spaces (id, name, slug) values ('spc_alpha', 'Alpha', 'alpha'), ('spc_beta', 'Beta', 'beta')
       on conflict (id) do nothing`,
    );
    const received: string[] = [];
    let alphaFails = true;
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      received.push(req.url ?? "/");
      const fail = (req.url ?? "").includes("alpha-retry") && alphaFails;
      res.writeHead(fail ? 500 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: !fail }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const alpha = await store.saveHook({ name: "Alpha retry", url: `http://127.0.0.1:${port}/alpha-retry` });
      const beta = await store.saveHook({ name: "Beta retry", url: `http://127.0.0.1:${port}/beta-retry` });
      await db.query("update note_hooks set space_id = 'spc_alpha' where id = $1", [alpha.id]);
      await db.query("update note_hooks set space_id = 'spc_beta' where id = $1", [beta.id]);
      await db.query(
        `insert into webhook_deliveries
           (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
            attempt_count, ok, status, route, next_attempt_at, space_id)
         values ('retry-a-0', 'evt-retry-a-0', 'global', $1, 'Alpha retry', $2, 'updated', '', '{}', 0, false, 'pending', 'global', now(), 'spc_alpha')`,
        [alpha.id, alpha.url],
      );
      await db.query(
        `insert into webhook_deliveries
           (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
            attempt_count, ok, status, route, next_attempt_at, space_id)
         values ('retry-b-0', 'evt-retry-b-0', 'global', $1, 'Beta retry', $2, 'updated', '', '{}', 0, false, 'pending', 'global', now(), 'spc_beta')`,
        [beta.id, beta.url],
      );
      await store.processDueDeliveries();
      alphaFails = false;
      await new Promise((resolve) => setTimeout(resolve, 30));
      await store.processDueDeliveries();
      const betaAt = received.indexOf("/beta-retry");
      const alphaSecond = received.indexOf("/alpha-retry", received.indexOf("/alpha-retry") + 1);
      expect(betaAt).toBeGreaterThanOrEqual(0);
      expect(alphaSecond).toBeGreaterThanOrEqual(0);
      expect(betaAt).toBeLessThan(alphaSecond);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("delivers a ping and member.deleted in a non-default Space", async () => {
    await db.query(`insert into spaces (id, name, slug) values ('spc_a', 'Space A', 'space-a') on conflict (id) do nothing`);
    await withHookServer(async (port, received) => {
      await runWithSpace("spc_a", async () => {
        const member = await store.createMember({
          name: "Space A Bot",
          handle: "space-a-bot",
          kind: "bot",
          webhookUrl: `http://127.0.0.1:${port}/space-a-member`,
        });
        await store.saveHook({ name: "Space A audit", url: `http://127.0.0.1:${port}/space-a-hook` });
        received.length = 0;
        const ping = await store.testMemberWebhook(member.id);
        expect(ping.ok, ping.text).toBe(true);
        const pingRow = await db.query<{ space_id: string; status: string; dead_reason: string }>(
          "select space_id, status, dead_reason from webhook_deliveries where target_id = $1 and event = 'test' order by created_at desc limit 1",
          [member.id],
        );
        expect(pingRow.rows[0]?.space_id).toBe("spc_a");
        expect(pingRow.rows[0]?.status).toBe("delivered");
        expect(pingRow.rows[0]?.dead_reason ?? "").not.toBe("space_mismatch");

        await store.deleteMember(member.id, { revokeKeys: false, expectedVersion: member.version });
        await store.flushNotifications();
        const deleted = received.filter((item) => item.body.event === "member.deleted");
        expect(deleted.length).toBeGreaterThan(0);
        expect(deleted[0]?.body.space_id).toBe("spc_a");
        expect(deleted[0]?.body.record_url ?? "").toBe("");
        const deletedRow = await db.query<{ status: string; dead_reason: string; space_id: string }>(
          "select status, dead_reason, space_id from webhook_deliveries where event = 'member.deleted' and space_id = 'spc_a' order by created_at desc limit 1",
        );
        expect(deletedRow.rows[0]?.status).toBe("delivered");
        expect(deletedRow.rows[0]?.dead_reason ?? "").not.toBe("space_mismatch");
      });
    });
  });

  it("does not regenerate a cleared HMAC secret on a later edit", async () => {
    const member = await store.createMember({
      name: "Clear Secret",
      handle: "clear-secret",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/clear-secret",
    });
    expect(member.hasWebhookSigningSecret).toBe(true);
    const cleared = await store.updateMember(member.id, { webhookSigningSecret: "" });
    expect(cleared.hasWebhookSigningSecret).toBe(false);
    const renamed = await store.updateMember(member.id, { role: "still clear" });
    expect(renamed.hasWebhookSigningSecret).toBe(false);

    const group = await store.createGroup({
      name: "Clear Group",
      webhookUrl: "http://127.0.0.1:9/clear-group",
    });
    expect(group.hasWebhookSigningSecret).toBe(true);
    await store.updateGroup(group.id, { webhookSigningSecret: "" });
    const groupAgain = await store.updateGroup(group.id, { description: "still clear" });
    expect(groupAgain.hasWebhookSigningSecret).toBe(false);

    const hook = await store.saveHook({ name: "Clear hook", url: "http://127.0.0.1:9/clear-hook" });
    expect(hook.hasSigningSecret).toBe(true);
    await store.saveHook({ id: hook.id, name: hook.name, url: hook.url, signingSecret: "" });
    const hookAgain = await store.saveHook({ id: hook.id, name: "Clear hook renamed", url: hook.url });
    expect(hookAgain.hasSigningSecret).toBe(false);
  });

  it("turns a webhook back on when its URL is set again", async () => {
    const member = await store.createMember({
      name: "Reenable Bot",
      handle: "reenable-bot",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/reenable",
      webhookLabels: ["urgent-reenable"],
    });
    await store.updateMember(member.id, { webhookUrl: "" });
    expect((await store.getMemberById(member.id))?.webhookEnabled).toBe(false);
    const restored = await store.updateMember(member.id, { webhookUrl: "http://127.0.0.1:9/reenable" });
    expect(restored.webhookEnabled).toBe(true);

    await store.updateMember(member.id, { webhookLabels: ["urgent-reenable"] });
    await deleteRegisteredLabel("urgent-reenable");
    expect(store.lastLabelDeleteWarning).toMatch(/turned off/);
    const reenabled = await store.updateMember(member.id, { webhookEnabled: true });
    expect(reenabled.webhookEnabled).toBe(true);

    const group = await store.createGroup({
      name: "Reenable Group",
      webhookUrl: "http://127.0.0.1:9/reenable-group",
    });
    const groupCleared = await store.updateGroup(group.id, { webhookUrl: "" });
    expect(groupCleared.webhookEnabled).toBe(false);
    const groupRestored = await store.updateGroup(group.id, { webhookUrl: "http://127.0.0.1:9/reenable-group" });
    expect(groupRestored.webhookEnabled).toBe(true);
    const groupDisabled = await store.updateGroup(group.id, { webhookEnabled: false });
    expect(groupDisabled.webhookEnabled).toBe(false);
    const groupOn = await store.updateGroup(group.id, { webhookEnabled: true });
    expect(groupOn.webhookEnabled).toBe(true);

    const hook = await store.saveHook({ name: "Reenable hook", url: "http://127.0.0.1:9/reenable-hook" });
    const hookOff = await store.saveHook({ id: hook.id, name: hook.name, url: hook.url, webhookEnabled: false });
    expect(hookOff.enabled).toBe(false);
    const hookOn = await store.saveHook({ id: hook.id, name: hook.name, url: hook.url, webhookEnabled: true });
    expect(hookOn.enabled).toBe(true);
  });

  it("keeps a concurrent record delivery while an import is running", async () => {
    await withHookServer(async (port, received) => {
      await store.saveHook({ name: "Concurrent audit", url: `http://127.0.0.1:${port}/concurrent` });
      const notes = Array.from({ length: 40 }, (_, index) => ({
        id: `imp-concurrent-${index}`,
        title: `Imported concurrent ${index}`,
        updatedAt: new Date().toISOString(),
      }));
      received.length = 0;
      const importing = store.importBoard(notes);
      const live = await store.createNote({ title: "Live during import", kind: "task" });
      await importing;
      await store.flushNotifications();
      const liveEvents = received.filter((item) => item.body.id === live.id || (item.body.record as { id?: string } | undefined)?.id === live.id);
      expect(liveEvents.length).toBeGreaterThan(0);
      const importedEvents = received.filter((item) => String(item.body.id ?? "").startsWith("imp-concurrent-"));
      expect(importedEvents).toHaveLength(0);
    });
  });

  it("emits import.completed only after a committed import, and emits nothing when the import rolls back", async () => {
    const boardEvents: string[] = [];
    const watched = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
      publicUrl: "https://board.example",
      startQueueWorker: false,
      onChange: (event) => {
        if (event.type === "board") boardEvents.push(event.type);
      },
    });
    try {
      await withHookServer(async (port, received) => {
        await watched.saveHook({ name: "Import completion", url: `http://127.0.0.1:${port}/import-complete` });
        received.length = 0;
        boardEvents.length = 0;
        await expect(
          watched.importBoard([
            {
              id: "imp-rollback-1",
              title: "Rolled back import",
              callerId: "missing-member-for-import",
              updatedAt: new Date().toISOString(),
            },
          ]),
        ).rejects.toThrow(/Directory member not found/);
        await watched.flushNotifications();
        expect(received.filter((item) => item.body.event === "import.completed")).toHaveLength(0);
        expect(boardEvents).toHaveLength(0);
        expect(await watched.getNoteById("imp-rollback-1")).toBeNull();

        received.length = 0;
        boardEvents.length = 0;
        await watched.importBoard([
          {
            id: "imp-commit-1",
            title: "Committed import",
            updatedAt: new Date().toISOString(),
          },
        ]);
        await watched.flushNotifications();
        const completed = received.filter((item) => item.body.event === "import.completed");
        expect(completed).toHaveLength(1);
        expect(boardEvents.length).toBeGreaterThan(0);
        expect(await watched.getNoteById("imp-commit-1")).toBeTruthy();
      });
    } finally {
      await watched.close();
    }
  });

  it("lets two overlapping imports finish without suppressing each other", async () => {
    await withHookServer(async (port, received) => {
      await store.saveHook({ name: "Overlap audit", url: `http://127.0.0.1:${port}/overlap` });
      received.length = 0;
      const first = store.importBoard(
        Array.from({ length: 20 }, (_, index) => ({
          id: `imp-overlap-a-${index}`,
          title: `Overlap A ${index}`,
          updatedAt: new Date().toISOString(),
        })),
      );
      const second = store.importBoard(
        Array.from({ length: 20 }, (_, index) => ({
          id: `imp-overlap-b-${index}`,
          title: `Overlap B ${index}`,
          updatedAt: new Date().toISOString(),
        })),
      );
      const live = await store.createNote({ title: "Live during overlapping imports", kind: "task" });
      await Promise.all([first, second]);
      await store.flushNotifications();
      const liveEvents = received.filter((item) => item.body.id === live.id || (item.body.record as { id?: string } | undefined)?.id === live.id);
      expect(liveEvents.length).toBeGreaterThan(0);
      const completed = received.filter((item) => item.body.event === "import.completed");
      expect(completed.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("does not disable another Space's hook when a shared label is deleted", async () => {
    await db.query(`insert into spaces (id, name, slug) values ('spc_a', 'Space A', 'space-a') on conflict (id) do nothing`);
    const other = await runWithSpace("spc_a", () =>
      store.createMember({
        name: "Shared Label Bot",
        handle: "shared-label-bot",
        kind: "bot",
        webhookUrl: "http://127.0.0.1:9/shared-label",
        webhookLabels: ["shared"],
      }),
    );
    await deleteRegisteredLabel("shared");
    const still = await runWithSpace("spc_a", () => store.getMemberById(other.id));
    expect(still?.webhookEnabled).toBe(true);
    expect(still?.webhookLabels).toContain("shared");
  });

  it("emits restore.completed for every restored Space", async () => {
    await db.query(
      `insert into spaces (id, name, slug) values ('spc_a', 'Space A', 'space-a'), ('spc_b', 'Space B', 'space-b')
       on conflict (id) do nothing`,
    );
    await withHookServer(async (port, received) => {
      const first = await store.saveHook({ name: "Restore A", url: `http://127.0.0.1:${port}/restore-a` });
      const second = await store.saveHook({ name: "Restore B", url: `http://127.0.0.1:${port}/restore-b` });
      await db.query("update note_hooks set space_id = 'spc_a' where id = $1", [first.id]);
      await db.query("update note_hooks set space_id = 'spc_b' where id = $1", [second.id]);
      received.length = 0;
      await store.afterBackupRestore();
      await store.flushNotifications();
      const spaces = received.filter((item) => item.body.event === "restore.completed").map((item) => item.body.space_id);
      expect(spaces).toEqual(expect.arrayContaining(["spc_a", "spc_b"]));
    });
  });

  it("strips sibling comment, changes, and tags from a confined out-of-filter payload", async () => {
    const hook = await store.saveHook({
      name: "Confine filter",
      url: "http://127.0.0.1:9/confine-filter",
      webhookLabels: ["for:alfred"],
    });
    const hidden = await store.createNote({ title: "Confine hidden card", kind: "task", tags: ["watchdog"] });
    const confine = (store as unknown as {
      confineHookPayload: (
        payload: unknown,
        spaceId: string,
        recordId: string,
        targetType: "global",
        targetId: string,
        route?: string,
      ) => Promise<Record<string, unknown>>;
    }).confineHookPayload.bind(store);
    for (const field of ["comment", "changes", "tags"] as const) {
      const confined = await confine(
        {
          id: hidden.id,
          title: hidden.title,
          comment: "confine secret comment",
          changes: { title: { from: "old-confine", to: "new-confine" } },
          tags: ["watchdog", "confine-secret-tag"],
        },
        "spc_default",
        hidden.id,
        "global",
        hook.id,
        "global",
      );
      const text = JSON.stringify(confined);
      expect(text, field).not.toContain("confine secret comment");
      expect(text, field).not.toContain("old-confine");
      expect(text, field).not.toContain("confine-secret-tag");
      expect(confined.comment).toBeUndefined();
      expect(confined.changes).toBeUndefined();
      expect(confined.tags).toBeUndefined();
    }
  });

  it("does not deliver a record that misses a hook filter, and keeps unmatched related ids out of the payload", async () => {
    await withHookServer(async (port, received) => {
      await store.saveHook({
        name: "Alfred only",
        url: `http://127.0.0.1:${port}/alfred-only`,
        webhookLabels: ["for:alfred"],
      });
      received.length = 0;
      const skipped = await store.createNote({ title: "No alfred label", kind: "task", tags: ["watchdog"] });
      await store.flushNotifications();
      expect(received.filter((item) => item.body.id === skipped.id || (item.body.record as { id?: string } | undefined)?.id === skipped.id)).toHaveLength(0);

      const matched = await store.createNote({ title: "Alfred card", kind: "task", tags: ["for:alfred"] });
      await store.flushNotifications();
      const hit = received.find((item) => item.body.id === matched.id || (item.body.record as { id?: string } | undefined)?.id === matched.id);
      expect(hit).toBeTruthy();
      expect(JSON.stringify(hit?.body ?? {})).toContain("Alfred card");
    });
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
