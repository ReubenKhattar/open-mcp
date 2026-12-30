import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decryptBackup, encryptBackup, readBackupFile } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import { insertWorkSpace, WORK_SPACE_ID } from "./spaces-fixture.js";

const HOOK = "unit-test-secret-encryption-key-2026";

type Hit = { path: string; body: Record<string, unknown> };

async function withReceiver(handler: (port: number, hits: Hit[]) => Promise<void>) {
  const hits: Hit[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      hits.push({
        path: req.url ?? "/",
        body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await handler(port, hits);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("restore.completed webhooks", () => {
  const opened: OpenMcpAppInstance[] = [];

  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function start(dataDir: string): Promise<OpenMcpAppInstance> {
    const instance = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: HOOK,
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    opened.push(instance);
    return instance;
  }

  async function backupFile(instance: OpenMcpAppInstance, dataDir: string, id: string): Promise<string> {
    const listed = await instance.app.request("http://127.0.0.1:3000/api/backups", { headers: adminHeaders() });
    const catalog = await listed.json() as { backups: { id: string; filename: string }[] };
    const row = catalog.backups.find((item) => item.id === id);
    if (!row?.filename) throw new Error("backup filename missing");
    return join(dataDir, "backups", row.filename);
  }

  it("emits restore.completed once per restored Space and keeps Space isolation", async () => {
    await withReceiver(async (port, hits) => {
      const dataDir = mkdtempSync(join(tmpdir(), "omcp-restore-ok-"));
      const instance = await start(dataDir);
      await insertWorkSpace(instance.db);
      await instance.app.request("http://127.0.0.1:3000/api/board", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ title: "Default restore secret title", kind: "task" }),
      });
      const defaultHook = await instance.app.request("http://127.0.0.1:3000/api/hooks", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ name: "Default restore", url: `http://127.0.0.1:${port}/default-restore` }),
      });
      expect(defaultHook.status).toBe(201);
      const workHook = await instance.app.request("http://127.0.0.1:3000/api/hooks", {
        method: "POST",
        headers: { ...adminHeaders(), "X-Open-MCP-Space": WORK_SPACE_ID },
        body: JSON.stringify({ name: "Work restore", url: `http://127.0.0.1:${port}/work-restore` }),
      });
      expect(workHook.status).toBe(201);
      const filtered = await instance.app.request("http://127.0.0.1:3000/api/hooks", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({
          name: "Filtered restore",
          url: `http://127.0.0.1:${port}/filtered-restore`,
          webhookLabels: ["for:alfred"],
        }),
      });
      expect(filtered.status).toBe(201);
      const excludeOnly = await instance.app.request("http://127.0.0.1:3000/api/hooks", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({
          name: "Exclude restore",
          url: `http://127.0.0.1:${port}/exclude-restore`,
          webhookLabels: ["-watchdog"],
        }),
      });
      expect(excludeOnly.status).toBe(201);
      const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
        method: "POST",
        headers: adminHeaders(),
        body: "{}",
      });
      const backup = await created.json() as { backup: { id: string } };
      hits.length = 0;
      const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ confirm: true }),
      });
      expect(restored.status).toBe(200);
      await instance.notesStore.flushNotifications();
      const completed = hits.filter((hit) => hit.body.event === "restore.completed");
      expect(completed.filter((hit) => hit.path === "/default-restore")).toHaveLength(1);
      expect(completed.filter((hit) => hit.path === "/work-restore")).toHaveLength(1);
      expect(completed.filter((hit) => hit.path === "/filtered-restore")).toHaveLength(0);
      expect(completed.filter((hit) => hit.path === "/exclude-restore")).toHaveLength(1);
      expect(completed.find((hit) => hit.path === "/default-restore")?.body.space_id).toBe("spc_default");
      expect(completed.find((hit) => hit.path === "/work-restore")?.body.space_id).toBe(WORK_SPACE_ID);
      expect(completed.find((hit) => hit.path === "/default-restore")?.body.slug).toBe("default");
      expect(completed.find((hit) => hit.path === "/work-restore")?.body.slug).toBe("work");
      expect(completed.every((hit) => hit.body.record_url === "")).toBe(true);
      const payload = JSON.stringify(completed);
      expect(payload).not.toContain("Default restore secret title");
      expect(payload).not.toMatch(/"record"\s*:/);
      expect(payload).not.toMatch(/"title"\s*:/);
      expect(payload).not.toMatch(/"comment"\s*:/);
      expect(payload).not.toMatch(/"changes"\s*:/);
      expect(payload).not.toMatch(/"tags"\s*:/);
    });
  });

  it("emits nothing when restore fails or rolls back", async () => {
    await withReceiver(async (port, hits) => {
      const dataDir = mkdtempSync(join(tmpdir(), "omcp-restore-fail-"));
      const instance = await start(dataDir);
      await instance.app.request("http://127.0.0.1:3000/api/hooks", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ name: "Failed restore", url: `http://127.0.0.1:${port}/failed-restore` }),
      });
      await instance.app.request("http://127.0.0.1:3000/api/board", {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ title: "Keep after failed restore", kind: "task" }),
      });
      const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
        method: "POST",
        headers: adminHeaders(),
        body: "{}",
      });
      const backup = await created.json() as { backup: { id: string } };
      const denied = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
        method: "POST",
        headers: adminHeaders(),
        body: "{}",
      });
      expect(denied.status).toBe(400);
      await instance.notesStore.flushNotifications();
      expect(hits.filter((hit) => hit.body.event === "restore.completed")).toHaveLength(0);

      const path = await backupFile(instance, dataDir, backup.backup.id);
      const snapshot = decryptBackup(readBackupFile(path), HOOK);
      const notes = snapshot.tables.board_notes ?? [];
      if (notes[0]) notes[0] = { ...notes[0], version: "DBTEXT already" };
      snapshot.tables.board_notes = notes;
      writeFileSync(path, JSON.stringify(encryptBackup(snapshot, HOOK, "manual")));
      hits.length = 0;
      const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ confirm: true }),
      });
      expect(restored.status).toBe(400);
      expect(await restored.json()).toEqual({ error: "restore_failed", code: "restore_failed" });
      await instance.notesStore.flushNotifications();
      expect(hits.filter((hit) => hit.body.event === "restore.completed")).toHaveLength(0);
      const board = await instance.app.request("http://127.0.0.1:3000/api/board", { headers: adminHeaders() });
      const payload = await board.json() as { notes: { title: string }[] };
      expect(payload.notes.some((note) => note.title === "Keep after failed restore")).toBe(true);
    });
  });
});
