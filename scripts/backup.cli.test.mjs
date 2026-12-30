import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BACKUP = resolve(ROOT, "scripts/backup.mjs");
const HOOK = "unit-test-secret-encryption-key-2026";
const tempDirs = [];

function runBackup(env) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, ["--", BACKUP], {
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

describe("scripts/backup.mjs", () => {
  it("writes an on-demand encrypted backup and copies it to the mirror", async () => {
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-cli-bak-"));
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-cli-mirror-"));
    tempDirs.push(dataDir, mirrorDir);
    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    await db.close();

    const result = await runBackup({
      PGLITE_DATA_DIR: dataDir,
      OPEN_MCP_HOOK_KEY: HOOK,
      OPEN_MCP_BACKUP_MIRROR_DIR: mirrorDir,
      DATABASE_URL: "",
    });
    expect(result.code).toBe(0);
    const local = readdirSync(join(dataDir, "backups")).filter((name) => name.endsWith(".json") && name.includes("manual"));
    expect(local.length).toBeGreaterThan(0);
    expect(existsSync(join(mirrorDir, local[0]))).toBe(true);
    const header = core.readBackupFile(join(dataDir, "backups", local[0]));
    expect(header.reason).toBe("manual");
    expect(header.ciphertext.length).toBeGreaterThan(20);
  });
});
