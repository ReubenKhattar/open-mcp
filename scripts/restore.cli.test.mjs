import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RESTORE = resolve(ROOT, "scripts/restore.mjs");
const HOOK = "unit-test-secret-encryption-key-2026";
const tempDirs = [];

function runRestore(args, env) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, ["--", RESTORE, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("exit", (code) => {
      resolveResult({ code: code ?? 1, output });
    });
  });
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/restore.mjs", () => {
  it("loads the compiled core package and restores a backup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-restore-cli-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: core.CORE_MIGRATIONS,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    const keys = new core.ApiKeyStore(db, { stateDir: dataDir, hookKey: HOOK });
    const created = await keys.createKey({ label: "cli-restore" });
    const backupPath = await core.writeBackup({
      db,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });
    await db.query("update mcp_keys set label = 'changed' where id = $1", [created.key.id]);
    await db.close();

    const result = await runRestore(["--file", backupPath, "--yes"], {
      OPEN_MCP_HOOK_KEY: HOOK,
      PGLITE_DATA_DIR: dataDir,
      DATABASE_URL: "",
    });
    expect(result.output).toContain("Restore complete.");
    expect(result.code).toBe(0);

    const restored = await core.createDbClient({ pgliteDataDir: dataDir });
    try {
      const row = await restored.query("select label from mcp_keys where id = $1", [created.key.id]);
      expect(row.rows[0]?.label).toBe("cli-restore");
    } finally {
      await restored.close();
    }
    expect(readdirSync(join(dataDir, "backups")).some((name) => name.includes("pre_restore"))).toBe(true);
  }, 30000);

  it("does not restore when --yes is false or missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-restore-confirm-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: core.CORE_MIGRATIONS,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    const keys = new core.ApiKeyStore(db, { stateDir: dataDir, hookKey: HOOK });
    const created = await keys.createKey({ label: "cli-restore" });
    const backupPath = await core.writeBackup({
      db,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });
    await db.query("update mcp_keys set label = 'changed' where id = $1", [created.key.id]);
    await db.close();

    for (const args of [
      ["--file", backupPath],
      ["--file", backupPath, "--yes", "false"],
      ["--file", backupPath, "--yes", "true"],
      ["--file", backupPath, "--yes=false"],
      ["--file", backupPath, "--yes", "1"],
    ]) {
      const result = await runRestore(args, {
        OPEN_MCP_HOOK_KEY: HOOK,
        PGLITE_DATA_DIR: dataDir,
        DATABASE_URL: "",
      });
      expect(result.code).toBe(2);
    }

    const restored = await core.createDbClient({ pgliteDataDir: dataDir });
    try {
      const row = await restored.query("select label from mcp_keys where id = $1", [created.key.id]);
      expect(row.rows[0]?.label).toBe("changed");
    } finally {
      await restored.close();
    }
  }, 30000);
});
