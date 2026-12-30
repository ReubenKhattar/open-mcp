import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BACKUP_UPLOAD_MAX_BYTES } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

const HOOK = "unit-test-secret-encryption-key-2026";

describe("backup upload, preview, and restore API", () => {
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

  it("rejects backup upload without admin auth", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-up-auth-")));
    const res = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("rejects a backup upload over the size cap", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-up-size-")));
    const res = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: {
        ...adminHeaders(),
        "content-type": "application/json",
        "content-length": String(BACKUP_UPLOAD_MAX_BYTES + 1),
      },
      body: "{}",
    });
    expect(res.status).toBe(413);
    const body = await res.json() as { error: string };
    expect(body.error).toContain("byte limit");
  });

  it("restores from an uploaded backup on a fresh install", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "omcp-src-"));
    const source = await start(sourceDir);
    const created = await source.app.request("http://127.0.0.1:3000/api/board", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ title: "Fresh restore card", body: "keep me" }),
    });
    expect(created.status).toBe(201);
    const backupRes = await source.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(backupRes.status).toBe(201);
    const backupBody = await backupRes.json() as { backup: { id: string } };
    const download = await source.app.request(`http://127.0.0.1:3000/api/backups/${backupBody.backup.id}/download`, {
      headers: adminHeaders(),
    });
    expect(download.status).toBe(200);
    const bytes = Buffer.from(await download.arrayBuffer());
    expect(bytes.toString("utf8")).not.toContain("Fresh restore card");

    const fresh = await start(mkdtempSync(join(tmpdir(), "omcp-fresh-up-")));
    const upload = await fresh.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
        "content-type": "application/json",
      },
      body: bytes,
    });
    expect(upload.status).toBe(200);
    const uploaded = await upload.json() as {
      backup: { id: string };
      preview: { previewId: string; path: string; inactiveKeys: boolean };
    };
    expect(uploaded.preview.previewId).toBe(uploaded.backup.id);
    expect(uploaded.preview.path).toBe("disaster");

    const preview = await fresh.app.request(`http://127.0.0.1:3000/api/backups/${uploaded.backup.id}/restore?dry_run=1`, {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(preview.status).toBe(200);

    const restored = await fresh.app.request(`http://127.0.0.1:3000/api/backups/${uploaded.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ keepKeysInactive: true }),
    });
    expect(restored.status).toBe(200);
    const board = await fresh.app.request("http://127.0.0.1:3000/api/board", { headers: adminHeaders() });
    const payload = await board.json() as { notes: { title: string }[] };
    expect(payload.notes.some((note) => note.title === "Fresh restore card")).toBe(true);
    const listed = await fresh.app.request("http://127.0.0.1:3000/api/backups", { headers: adminHeaders() });
    const listBody = await listed.json() as { backups: { reason: string }[] };
    expect(listBody.backups.some((row) => row.reason === "pre_restore")).toBe(true);
  });
});
