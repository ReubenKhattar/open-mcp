import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decryptBackup, encryptBackup, readBackupFile } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

const HOOK = "unit-test-secret-encryption-key-2026";
const OTHER_HOOK = "other-hook-encryption-key-2026";
const LEAKS = ["DBTEXT", "invalid input syntax", "sqlite", "SQLITE", "board_notes", "version"];

function assertNoLeak(text: string) {
  for (const leak of LEAKS) {
    expect(text, leak).not.toContain(leak);
  }
}

describe("restore error allowlist", () => {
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

  async function backupPath(instance: OpenMcpAppInstance, dataDir: string, id: string): Promise<string> {
    const listed = await instance.app.request("http://127.0.0.1:3000/api/backups", { headers: adminHeaders() });
    const catalog = await listed.json() as { backups: { id: string; filename: string }[] };
    const row = catalog.backups.find((item) => item.id === id);
    if (!row?.filename) throw new Error("backup filename missing");
    return join(dataDir, "backups", row.filename);
  }

  async function seedBackup(instance: OpenMcpAppInstance): Promise<string> {
    await instance.app.request("http://127.0.0.1:3000/api/board", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ title: "Allowlist card", kind: "task" }),
    });
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    return backup.backup.id;
  }

  function craftVersion(path: string, version: unknown) {
    const snapshot = decryptBackup(readBackupFile(path), HOOK);
    const notes = snapshot.tables.board_notes ?? [];
    if (!notes[0]) throw new Error("expected a board note in the backup");
    notes[0] = { ...notes[0], version };
    snapshot.tables.board_notes = notes;
    writeFileSync(path, JSON.stringify(encryptBackup(snapshot, HOOK, "manual")));
  }

  async function mcpRestore(instance: OpenMcpAppInstance, id: string, confirm: unknown = true) {
    const res = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "restore_backup", arguments: { id, confirm, space: "spc_default" } },
      }),
    });
    const text = await res.text();
    return { res, text, body: JSON.parse(text) as { error?: { code: number; message: string; data?: { code?: string } }; result?: unknown } };
  }

  const crafted = ["DBTEXT already", "DBTEXT schema", "DBTEXT preview", "DBTEXT not found", "not-an-integer"];

  it("returns restore_failed on REST for crafted integer values and leaks no database text", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-restore-allow-rest-"));
    const instance = await start(dataDir);
    const id = await seedBackup(instance);
    const path = await backupPath(instance, dataDir, id);
    for (const version of crafted) {
      craftVersion(path, version);
      const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${id}/restore`, {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ confirm: true }),
      });
      expect(restored.status).toBe(400);
      const body = await restored.json();
      expect(body).toEqual({ error: "restore_failed", code: "restore_failed" });
      assertNoLeak(JSON.stringify(body));
    }
  });

  it("returns restore_failed on MCP for crafted integer values and leaks no database text", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-restore-allow-mcp-"));
    const instance = await start(dataDir);
    const id = await seedBackup(instance);
    const path = await backupPath(instance, dataDir, id);
    for (const version of crafted) {
      craftVersion(path, version);
      const restored = await mcpRestore(instance, id);
      expect(restored.body.error).toEqual({
        code: -32000,
        message: "restore_failed",
        data: { code: "restore_failed" },
      });
      expect(restored.body.result).toBeUndefined();
      assertNoLeak(restored.text);
    }
  });

  it("returns typed validation codes for confirm, decrypt, and unsupported version", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-restore-allow-valid-"));
    const instance = await start(dataDir);
    const id = await seedBackup(instance);
    const path = await backupPath(instance, dataDir, id);

    const missing = await instance.app.request(`http://127.0.0.1:3000/api/backups/${id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({
      error: "restore_confirm_required",
      code: "restore_confirm_required",
      message: "Restore requires confirm=true.",
    });
    const missingMcp = await mcpRestore(instance, id, false);
    expect(missingMcp.body.error?.data?.code).toBe("restore_confirm_required");
    expect(missingMcp.body.error?.message).toBe("Restore requires confirm=true.");

    const snapshot = decryptBackup(readBackupFile(path), HOOK);
    writeFileSync(path, JSON.stringify(encryptBackup(snapshot, OTHER_HOOK, "manual")));
    const decryptRest = await instance.app.request(`http://127.0.0.1:3000/api/backups/${id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(decryptRest.status).toBe(400);
    expect(await decryptRest.json()).toEqual({
      error: "backup_decrypt_failed",
      code: "backup_decrypt_failed",
      message: "Backup decrypt failed",
    });
    const decryptMcp = await mcpRestore(instance, id);
    expect(decryptMcp.body.error?.data?.code).toBe("backup_decrypt_failed");
    expect(decryptMcp.body.error?.message).toBe("Backup decrypt failed");

    const header = JSON.parse(JSON.stringify(encryptBackup(snapshot, HOOK, "manual"))) as Record<string, unknown>;
    header.version = 2;
    writeFileSync(path, JSON.stringify(header));
    const versionRest = await instance.app.request(`http://127.0.0.1:3000/api/backups/${id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(versionRest.status).toBe(400);
    expect(await versionRest.json()).toEqual({
      error: "backup_unsupported_version",
      code: "backup_unsupported_version",
      message: "Unsupported backup version.",
    });
    const versionMcp = await mcpRestore(instance, id);
    expect(versionMcp.body.error?.data?.code).toBe("backup_unsupported_version");
    expect(versionMcp.body.error?.message).toBe("Unsupported backup version.");
  });
});
