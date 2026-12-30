import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

  it("calls the backup API at PORT when OPEN_MCP_BASE_URL is unset", async () => {
    const { createServer } = await import("node:http");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-cli-port-"));
    tempDirs.push(dataDir);
    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: core.CORE_MIGRATIONS,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    await db.close();
    writeFileSync(join(dataDir, "server.lock"), String(process.pid));
    let hit = "";
    const server = createServer((req, res) => {
      hit = req.url ?? "";
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ backup: { id: "from-port" } }));
    });
    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const result = await runBackup({
        PGLITE_DATA_DIR: dataDir,
        OPEN_MCP_HOOK_KEY: HOOK,
        ADMIN_PASSWORD: "cli-admin-password",
        OPEN_MCP_BASE_URL: "",
        PORT: String(port),
        DATABASE_URL: "",
      });
      expect(result.code).toBe(0);
      expect(hit).toBe("/api/backups");
      expect(result.output).toContain("from-port");
    } finally {
      await new Promise((resolveClose, reject) => server.close((err) => err ? reject(err) : resolveClose()));
    }
  });
});
