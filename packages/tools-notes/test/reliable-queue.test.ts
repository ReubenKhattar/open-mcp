import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import {
  NOTES_MIGRATIONS,
  NotesStore,
  assertSafeWebhookDestination,
  normalizeMemberWebhookUrl,
  normalizeWebhookUrl,
  postWebhookJson,
  setWebhookLookupForTests,
  signWebhookBody,
  verifyWebhookSignature,
} from "../src/index.js";

type Captured = {
  path: string;
  headers: IncomingMessage["headers"];
  raw: string;
  body: Record<string, unknown>;
};

async function withHookServer(
  handler: (port: number, received: Captured[], setStatus: (code: number) => void) => Promise<void>,
) {
  const received: Captured[] = [];
  let statusCode = 200;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      received.push({
        path: req.url ?? "/",
        headers: req.headers,
        raw,
        body: JSON.parse(raw || "{}") as Record<string, unknown>,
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

describe("reliable Board queue, signatures, labels, and polling", () => {
  let db: DbClient;
  let store: NotesStore;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
      webhookRetry: { maxAttempts: 3, retryBaseMs: 1, maxAgeMs: 60_000 },
    });
  });

  afterAll(async () => {
    await store.close();
    await db.close();
  });

  it("signs webhook bodies with a known HMAC-SHA256 vector", () => {
    const secret = "test-signing-secret";
    const timestamp = "1700000000";
    const rawBody = '{"hello":"world"}';
    const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
    expect(expected).toBe("952a5c3267284ceb71d54882591aae3c29ec3daf0847e3aebeb9f52eafc50542");
    expect(signWebhookBody(secret, timestamp, rawBody)).toBe(`sha256=${expected}`);
    expect(
      verifyWebhookSignature({
        secret,
        timestamp,
        rawBody,
        signature: `sha256=${expected}`,
        nowSec: 1700000000,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        secret,
        timestamp,
        rawBody,
        signature: `sha256=${expected}`,
        nowSec: 1700000000 + 301,
      }),
    ).toBe(false);
  });

  it("delivers signed headers, stable delivery ids, and event ids", async () => {
    await withHookServer(async (port, received) => {
      const member = await store.createMember({
        name: "Signed Bot",
        handle: "signed-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/signed`,
        webhookSecret: "bearer-secret",
        webhookSigningSecret: "test-signing-secret",
        upsert: true,
      });
      expect(member.hasWebhookSigningSecret).toBe(true);
      expect(JSON.stringify(member)).not.toContain("test-signing-secret");

      const listed = await store.listMembers();
      expect(JSON.stringify(listed)).not.toContain("test-signing-secret");

      const owner = await store.ensureOwnerMember({ name: "Owner", handle: "owner-signed" });
      const note = await store.createNote({
        title: "Signed handoff",
        kind: "handoff",
        assignedToId: member.id,
        actorId: owner.id,
      });
      await store.flushNotifications();
      expect(received.length).toBeGreaterThan(0);
      const hit = received.find((item) => item.body.event === "created" || item.body.event === "assigned") ?? received[0];
      const timestamp = String(hit.headers["x-open-mcp-timestamp"] ?? "");
      const signature = String(hit.headers["x-open-mcp-signature"] ?? "");
      const deliveryId = String(hit.headers["x-open-mcp-delivery"] ?? "");
      const eventId = String(hit.headers["x-open-mcp-event-id"] ?? "");
      expect(timestamp).toMatch(/^\d+$/);
      expect(signature.startsWith("sha256=")).toBe(true);
      expect(deliveryId).toBeTruthy();
      expect(eventId).toBeTruthy();
      expect(hit.body.delivery_id).toBe(deliveryId);
      expect(hit.body.event_id).toBe(eventId);
      expect(
        verifyWebhookSignature({
          secret: "test-signing-secret",
          timestamp,
          rawBody: hit.raw,
          signature,
        }),
      ).toBe(true);
      expect(hit.headers.authorization).toBe("Bearer bearer-secret");
      expect(note.id).toBeTruthy();
    });
  });

  it("routes by labels and dedupes a target that matches multiple routes", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.ensureOwnerMember({ name: "Owner", handle: "owner-labels" });
      const member = await store.createMember({
        name: "Label Bot",
        handle: "label-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/label`,
        webhookLabels: ["for:local-agent"],
        upsert: true,
      });
      await store.createNote({
        title: "Label routed card",
        kind: "task",
        assignedToId: member.id,
        tags: ["for:local-agent"],
        actorId: owner.id,
      });
      await store.flushNotifications();
      const memberHits = received.filter((item) => item.path === "/label");
      expect(memberHits.length).toBe(1);

      received.length = 0;
      await store.createNote({
        title: "Actor should not loop",
        kind: "task",
        tags: ["for:local-agent"],
        actorId: member.id,
      });
      await store.flushNotifications();
      expect(received.filter((item) => item.path === "/label").length).toBe(0);
    });
  });

  it("keeps delivery ids stable across retries", async () => {
    await withHookServer(async (port, received, setStatus) => {
      const member = await store.createMember({
        name: "Retry Stable",
        handle: "retry-stable",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/stable`,
        upsert: true,
      });
      setStatus(500);
      const failed = await store.testMemberWebhook(member.id);
      expect(failed.ok).toBe(false);
      expect(received.length).toBe(3);
      const ids = received.map((item) => item.headers["x-open-mcp-delivery"]);
      expect(new Set(ids).size).toBe(1);
      const deliveries = await store.listDeliveries({ targetId: member.id, event: "test" });
      expect(deliveries[0]?.id).toBe(ids[0]);
      expect(deliveries[0]?.status).toBe("dead");
    });
  });

  it("lists changes with a sequence cursor, including same-millisecond writes and pagination", async () => {
    const first = await store.createNote({ title: "Change A", body: "one" });
    const second = await store.createNote({ title: "Change B", body: "two" });
    await store.updateNote(first.id, { body: "one-updated" });
    const page1 = await store.listChanges({ limit: 2 });
    expect(page1.changes.length).toBe(2);
    expect(page1.next_cursor).toBeTruthy();
    const page2 = await store.listChanges({ cursor: page1.next_cursor, limit: 10 });
    const ids = [...page1.changes, ...page2.changes].map((item) => item.recordId);
    expect(ids).toContain(first.id);
    expect(ids).toContain(second.id);
    const seqs = [...page1.changes, ...page2.changes].map((item) => item.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);

    const assigned = await store.createMember({ name: "Assignee", handle: "assignee-changes", upsert: true });
    const labeled = await store.createNote({
      title: "Labeled change",
      assignedToId: assigned.id,
      tags: ["for:cloud-agent"],
    });
    const filtered = await store.listChanges({ assignedTo: assigned.handle, label: "for:cloud-agent", limit: 20 });
    expect(filtered.changes.some((item) => item.recordId === labeled.id)).toBe(true);
  });

  it("persists the queue across restart and dead-letters at the attempt limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-queue-"));
    const firstDb = await createDbClient({ pgliteDataDir: dir });
    await runMigrations(firstDb, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    const first = new NotesStore(firstDb, {
      hookSecret: "unit-test-secret-encryption-key-2026",
      webhookRetry: { maxAttempts: 2, retryBaseMs: 30_000, maxAgeMs: 60_000 },
      startQueueWorker: false,
    });
    const member = await first.createMember({
      name: "Offline Persist",
      handle: "offline-persist",
      kind: "bot",
      webhookUrl: "http://127.0.0.1:9/persist",
      upsert: true,
    });
    const owner = await first.ensureOwnerMember({ name: "Owner", handle: "owner-persist" });
    await first.createNote({
      title: "Queued while offline",
      kind: "handoff",
      assignedToId: member.id,
      actorId: owner.id,
    });
    await first.flushNotifications();
    const pending = await first.listDeliveries({ targetId: member.id });
    expect(pending[0]?.status === "retrying" || pending[0]?.status === "pending" || pending[0]?.attemptCount).toBeTruthy();
    const deliveryId = pending[0]!.id;
    await first.close();
    await firstDb.close();

    const secondDb = await createDbClient({ pgliteDataDir: dir });
    await runMigrations(secondDb, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    const second = new NotesStore(secondDb, {
      hookSecret: "unit-test-secret-encryption-key-2026",
      webhookRetry: { maxAttempts: 2, retryBaseMs: 1, maxAgeMs: 60_000 },
    });
    await secondDb.query("update webhook_deliveries set next_attempt_at = now() where id = $1", [deliveryId]);
    await second.drainDueDeliveries(10_000);
    const resumed = await second.getDelivery(deliveryId);
    expect(resumed?.id).toBe(deliveryId);
    expect(resumed?.attemptCount).toBeGreaterThanOrEqual(1);
    expect(["retrying", "dead", "pending"]).toContain(resumed?.status);
    if ((resumed?.attemptCount ?? 0) >= 2) expect(resumed?.status).toBe("dead");
    await second.close();
    await secondDb.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("allows and denies LAN HTTP according to the policy matrix, including DNS rebinding", async () => {
    expect(normalizeWebhookUrl("https://example.com/hook")).toBe("https://example.com/hook");
    expect(normalizeWebhookUrl("http://127.0.0.1:8787/hook")).toBe("http://127.0.0.1:8787/hook");
    expect(normalizeWebhookUrl("http://localhost:8787/hook")).toBe("http://localhost:8787/hook");
    expect(normalizeWebhookUrl("http://192.168.1.20:8787/hook")).toBeNull();
    expect(normalizeWebhookUrl("http://10.0.0.8:8787/hook", { allowLanHttp: true })).toBe("http://10.0.0.8:8787/hook");
    expect(normalizeWebhookUrl("http://172.16.4.4:8787/hook", { allowLanHttp: true })).toBe("http://172.16.4.4:8787/hook");
    expect(normalizeWebhookUrl("http://169.254.10.2:8787/hook", { allowLanHttp: true })).toBe("http://169.254.10.2:8787/hook");
    expect(normalizeWebhookUrl("http://agent.local:8787/hook", { allowLanHttp: true })).toBe("http://agent.local:8787/hook");
    expect(normalizeWebhookUrl("http://host.docker.internal:8787/hook", { allowLanHttp: true })).toBe(
      "http://host.docker.internal:8787/hook",
    );
    expect(normalizeWebhookUrl("http://example.com/hook", { allowLanHttp: true })).toBeNull();
    expect(normalizeWebhookUrl("http://8.8.8.8/hook", { allowLanHttp: true })).toBeNull();
    expect(normalizeWebhookUrl("http://0.0.0.0/hook", { allowLanHttp: true })).toBeNull();
    expect(normalizeWebhookUrl("http://0.1.2.3/hook", { allowLanHttp: true })).toBeNull();
    expect(normalizeWebhookUrl("https://0.0.0.0/hook")).toBeNull();
    expect(normalizeWebhookUrl("http://[::]/hook", { allowLanHttp: true })).toBeNull();
    expect(normalizeWebhookUrl("https://[::]/hook")).toBeNull();
    expect(normalizeWebhookUrl("https://127.0.0.1/hook")).toBe("https://127.0.0.1/hook");
    expect(normalizeWebhookUrl("https://192.168.1.20/hook")).toBe("https://192.168.1.20/hook");
    expect(normalizeWebhookUrl("https://0.0.0.0/hook")).toBeNull();
    expect(normalizeWebhookUrl("http://[::ffff:0.0.0.0]/hook", { allowLanHttp: true })).toBeNull();
    expect(normalizeWebhookUrl("http://[::ffff:10.0.0.8]/hook")).toBeNull();
    expect(normalizeWebhookUrl("http://[::ffff:10.0.0.8]/hook", { allowLanHttp: true })).toBeTruthy();
    expect(normalizeMemberWebhookUrl("http://192.168.1.20/hook")).toBeNull();
    expect(normalizeMemberWebhookUrl("http://192.168.1.20/hook", true)).toBe("http://192.168.1.20/hook");

    await expect(assertSafeWebhookDestination("http://127.0.0.1:9/ok")).resolves.toContain("127.0.0.1");
    await expect(assertSafeWebhookDestination("http://example.com/hook", { allowLanHttp: true })).rejects.toThrow();
    await expect(assertSafeWebhookDestination("http://0.0.0.0/hook", { allowLanHttp: true })).rejects.toThrow();
  });

  it("resolves an HTTPS hostname once, checks every address, and pins the connection", async () => {
    const { resolvePinnedWebhookDestination } = await import("../src/webhook-url.js");
    setWebhookLookupForTests(async () => [{ address: "0.0.0.0", family: 4 }]);
    try {
      await expect(resolvePinnedWebhookDestination("https://rebind.example/hook")).rejects.toThrow(/unspecified or reserved/);
    } finally {
      setWebhookLookupForTests();
    }

    let calls = 0;
    setWebhookLookupForTests(async () => {
      calls += 1;
      if (calls === 1) return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "0.0.0.0", family: 4 }];
    });
    try {
      const pinned = await resolvePinnedWebhookDestination("https://pinned-https.example/hook");
      expect(pinned.addresses).toEqual([{ address: "127.0.0.1", family: 4 }]);
      expect(calls).toBe(1);
    } finally {
      setWebhookLookupForTests();
    }
  });

  it("pins the first validated DNS answer and ignores a later flipped resolution", async () => {
    await withHookServer(async (port, received) => {
      let calls = 0;
      setWebhookLookupForTests(async () => {
        calls += 1;
        if (calls === 1) return [{ address: "127.0.0.1", family: 4 }];
        return [{ address: "8.8.8.8", family: 4 }];
      });
      try {
        const result = await postWebhookJson(
          `http://pinned.local:${port}/pinned`,
          "",
          JSON.stringify({ ok: true }),
          4000,
          { urlPolicy: { allowLanHttp: true, grandfatherStoredLanHttp: false } },
        );
        expect(result.ok, result.text).toBe(true);
        expect(received.length).toBe(1);
        expect(calls).toBe(1);
      } finally {
        setWebhookLookupForTests();
      }
    });
  });

  it("flags grandfathered LAN HTTP targets and revokes them", async () => {
    await store.updateSettings({ allowLanHttp: true, revokeGrandfatheredLanHttp: false });
    const member = await store.createMember({
      name: "Lan Bot",
      handle: "lan-bot",
      kind: "bot",
      webhookUrl: "http://192.168.10.20:8787/hook",
      upsert: true,
    });
    await store.updateSettings({ allowLanHttp: false });
    const listed = await store.listMembers();
    expect(listed.find((item) => item.id === member.id)?.lanHttpGrandfathered).toBe(true);

    const revoked = await store.revokeGrandfatheredLanHttp();
    expect(revoked.settings.revokeGrandfatheredLanHttp).toBe(true);
    const after = await store.listMembers();
    expect(after.find((item) => item.id === member.id)?.lanHttpGrandfathered).toBe(false);
    await store.updateSettings({ revokeGrandfatheredLanHttp: false, allowLanHttp: false });
  });

  it("records status quickly when a receiver stalls or floods the response body", async () => {
    const slow = createServer((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{");
    });
    const huge = createServer((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("x".repeat(64 * 1024));
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", () => resolve()));
    await new Promise<void>((resolve) => huge.listen(0, "127.0.0.1", () => resolve()));
    const slowPort = typeof slow.address() === "object" && slow.address() ? (slow.address() as { port: number }).port : 0;
    const hugePort = typeof huge.address() === "object" && huge.address() ? (huge.address() as { port: number }).port : 0;
    try {
      const started = Date.now();
      const slowResult = await postWebhookJson(`http://127.0.0.1:${slowPort}/slow`, "", "{}", 800);
      expect(Date.now() - started).toBeLessThan(2500);
      expect(slowResult.status).toBe(200);
      expect(slowResult.ok).toBe(true);

      const hugeStarted = Date.now();
      const hugeResult = await postWebhookJson(`http://127.0.0.1:${hugePort}/huge`, "", "{}", 2000);
      expect(Date.now() - hugeStarted).toBeLessThan(2500);
      expect(hugeResult.status).toBe(200);
      expect(hugeResult.ok).toBe(true);
      expect((hugeResult.bodySnippet ?? "").length).toBeLessThanOrEqual(2048);
      expect((hugeResult.bodySnippet ?? "").length).toBeGreaterThan(0);
    } finally {
      slow.closeAllConnections?.();
      huge.closeAllConnections?.();
      await new Promise<void>((resolve) => slow.close(() => resolve()));
      await new Promise<void>((resolve) => huge.close(() => resolve()));
    }
  });

  it("keeps old Bearer-only webhook configs working", async () => {
    await withHookServer(async (port, received) => {
      const member = await store.createMember({
        name: "Legacy Bot",
        handle: "legacy-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/legacy`,
        webhookSecret: "legacy-bearer",
        upsert: true,
      });
      expect(member.hasWebhookSigningSecret).toBe(true);
      await store.updateMember(member.id, { webhookSigningSecret: "" });
      const cleared = await store.getMemberById(member.id);
      expect(cleared?.hasWebhookSigningSecret).toBe(false);
      const result = await store.testMemberWebhook(member.id);
      expect(result.ok).toBe(true);
      expect(received[0]?.headers.authorization).toBe("Bearer legacy-bearer");
      expect(received[0]?.headers["x-open-mcp-delivery"]).toBeTruthy();
      expect(received[0]?.headers["x-open-mcp-signature"]).toBeUndefined();
    });
  });
});
