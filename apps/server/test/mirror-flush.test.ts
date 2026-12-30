import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureDenylist, mirrorQueuePending } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD } from "./admin-auth.js";

describe("denylist mirror flush interval", () => {
  let instance: OpenMcpAppInstance | undefined;
  const previousFlush = process.env.OPEN_MCP_MIRROR_FLUSH_MS;
  const previousMirror = process.env.OPEN_MCP_BACKUP_MIRROR_DIR;

  afterEach(async () => {
    await instance?.close();
    instance = undefined;
    if (previousFlush === undefined) delete process.env.OPEN_MCP_MIRROR_FLUSH_MS;
    else process.env.OPEN_MCP_MIRROR_FLUSH_MS = previousFlush;
    if (previousMirror === undefined) delete process.env.OPEN_MCP_BACKUP_MIRROR_DIR;
    else process.env.OPEN_MCP_BACKUP_MIRROR_DIR = previousMirror;
  });

  it("flushes a pending mirror queue on the interval without overlapping", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-mirror-"));
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-dest-"));
    process.env.OPEN_MCP_MIRROR_FLUSH_MS = "40";
    process.env.OPEN_MCP_BACKUP_MIRROR_DIR = mirrorDir;
    instance = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    ensureDenylist(dataDir, [], true);
    writeFileSync(join(dataDir, "denylist-mirror-queue.json"), `${JSON.stringify({ pending: true })}\n`);
    expect(mirrorQueuePending(dataDir)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mirrorQueuePending(dataDir)).toBe(false);
  });

  it("keeps serving when a corrupt denylist blocks the mirror flush", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-mirror-bad-"));
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-dest-"));
    process.env.OPEN_MCP_MIRROR_FLUSH_MS = "40";
    process.env.OPEN_MCP_BACKUP_MIRROR_DIR = mirrorDir;
    instance = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    writeFileSync(join(dataDir, "revoked-keys.json"), "{broken");
    writeFileSync(join(dataDir, "denylist-mirror-queue.json"), `${JSON.stringify({ pending: true })}\n`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const health = await instance.app.request("http://127.0.0.1/api/health");
    expect(health.status).toBe(200);
    const settings = await instance.app.request("http://127.0.0.1/api/settings", {
      headers: { authorization: `Bearer ${TEST_ADMIN_PASSWORD}` },
    });
    expect(settings.status).toBe(200);
    const body = await settings.json() as { denylistWarning?: string | null };
    expect(body.denylistWarning).toMatch(/unreadable/);
  });
});
