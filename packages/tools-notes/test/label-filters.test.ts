import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import {
  NOTES_MIGRATIONS,
  NotesStore,
  globalHookMatchesLabels,
  parseLabelFilters,
} from "../src/index.js";

async function withHookServer(handler: (port: number, received: { path: string; body: string }[]) => Promise<void>) {
  const received: { path: string; body: string }[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ path: req.url ?? "/", body: Buffer.concat(chunks).toString("utf8") });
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

describe("global hook label filters", () => {
  it("matches the include and exclude matrix", () => {
    expect(globalHookMatchesLabels([], ["watchdog"])).toBe(true);
    expect(globalHookMatchesLabels(["for:alfred"], ["for:alfred"])).toBe(true);
    expect(globalHookMatchesLabels(["for:alfred"], ["other"])).toBe(false);
    expect(globalHookMatchesLabels(["-watchdog"], ["watchdog"])).toBe(false);
    expect(globalHookMatchesLabels(["-watchdog"], ["for:alfred"])).toBe(true);
    expect(globalHookMatchesLabels(["for:alfred", "-watchdog"], ["for:alfred", "watchdog"])).toBe(false);
    expect(globalHookMatchesLabels([" For:alfred ", "- Watchdog "], ["for:alfred"])).toBe(true);
    expect(parseLabelFilters([" For:alfred ", "- Watchdog "]).entries).toEqual(["for:alfred", "-watchdog"]);
    expect(() => parseLabelFilters(["-"], { strict: true })).toThrow(/Invalid label filter/);
  });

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

  async function fire(title: string, tags: string[]) {
    const note = await store.createNote({ title, kind: "task", tags });
    await store.flushNotifications();
    return note;
  }

  it("keeps unlabeled global hooks firing and applies include, exclude, and conflict rules", async () => {
    await withHookServer(async (port, received) => {
      const open = await store.saveHook({ name: "Open firehose", url: `http://127.0.0.1:${port}/open` });
      expect(open.webhookLabels).toEqual([]);
      await store.saveHook({ name: "Include", url: `http://127.0.0.1:${port}/include`, webhookLabels: ["for:alfred"] });
      await store.saveHook({ name: "Exclude", url: `http://127.0.0.1:${port}/exclude`, webhookLabels: ["-watchdog"] });
      await store.saveHook({
        name: "Both",
        url: `http://127.0.0.1:${port}/both`,
        webhookLabels: ["for:alfred", "-watchdog"],
      });

      received.length = 0;
      await fire("Plain card", []);
      expect(received.filter((item) => item.path === "/open").some((item) => item.body.includes("Plain card"))).toBe(true);
      expect(received.some((item) => item.path === "/include")).toBe(false);
      expect(received.filter((item) => item.path === "/exclude").some((item) => item.body.includes("Plain card"))).toBe(true);
      expect(received.some((item) => item.path === "/both")).toBe(false);

      const hooks = await store.listHooks();
      expect(hooks.find((hook) => hook.name === "Open firehose")?.webhookLabels).toEqual([]);

      received.length = 0;
      await fire("Alfred card", ["for:alfred"]);
      expect(received.some((item) => item.path === "/include" && item.body.includes("Alfred card"))).toBe(true);
      expect(received.some((item) => item.path === "/both" && item.body.includes("Alfred card"))).toBe(true);

      received.length = 0;
      await fire("Watch card", ["watchdog", "for:alfred"]);
      expect(received.some((item) => item.path === "/open")).toBe(true);
      expect(received.some((item) => item.path === "/include")).toBe(true);
      expect(received.some((item) => item.path === "/exclude")).toBe(false);
      expect(received.some((item) => item.path === "/both")).toBe(false);
    });
  });

  it("rejects invalid filters and preserves existing unlabeled hooks", async () => {
    await expect(store.saveHook({
      name: "Bad",
      url: "http://127.0.0.1:9/bad",
      webhookLabels: ["-"],
    })).rejects.toThrow(/Invalid label filter/);

    const saved = await store.saveHook({
      name: "Normalized",
      url: "http://127.0.0.1:9/normalized",
      webhookLabels: [" For:alfred ", "- Watchdog "],
    });
    expect(saved.webhookLabels).toEqual(["for:alfred", "-watchdog"]);
  });

  it("uses labels after a change and does not re-filter a queued delivery", async () => {
    await withHookServer(async (port, received) => {
      const hook = await store.saveHook({
        name: "Skip watchdog",
        url: `http://127.0.0.1:${port}/skip`,
        webhookLabels: ["-watchdog"],
      });
      const note = await fire("Was watchdog", ["watchdog"]);
      expect(received.some((item) => item.body.includes("Was watchdog"))).toBe(false);

      received.length = 0;
      await store.updateNote(note.id, { tags: ["ops"] });
      await store.flushNotifications();
      expect(received.some((item) => item.body.includes("Was watchdog"))).toBe(true);

      const deliveries = await store.listDeliveries({ targetId: hook.id });
      const queued = deliveries.find((item) => item.recordId === note.id);
      expect(queued).toBeTruthy();
      await store.saveHook({
        id: hook.id,
        name: hook.name,
        url: hook.url,
        webhookLabels: ["-ops"],
      });
      received.length = 0;
      await store.retryDelivery(queued!.id);
      expect(received.length).toBeGreaterThan(0);
    });
  });

  it("lets a member exclude suppress a label subscription without changing assignee routing", async () => {
    await withHookServer(async (port, received) => {
      const owner = await store.ensureOwnerMember({ name: "Owner", handle: "owner-filters" });
      const member = await store.createMember({
        name: "Filter Bot",
        handle: "filter-bot",
        kind: "bot",
        webhookUrl: `http://127.0.0.1:${port}/member`,
        webhookLabels: ["for:alfred", "-watchdog"],
        upsert: true,
      });
      await store.createNote({
        title: "Excluded label card",
        kind: "task",
        tags: ["for:alfred", "watchdog"],
        actorId: owner.id,
      });
      await store.flushNotifications();
      expect(received.length).toBe(0);

      await store.createNote({
        title: "Assigned despite exclude",
        kind: "task",
        tags: ["watchdog"],
        assignedToId: member.id,
        actorId: owner.id,
      });
      await store.flushNotifications();
      expect(received.some((item) => item.body.includes("Assigned despite exclude"))).toBe(true);
    });
  });
});
