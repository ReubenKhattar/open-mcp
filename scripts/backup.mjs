#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
const envFile = readEnvFile(resolve(process.cwd(), ".env"));
const hookKey = process.env.OPEN_MCP_HOOK_KEY || envFile.OPEN_MCP_HOOK_KEY || "";
const databaseUrl = process.env.DATABASE_URL || envFile.DATABASE_URL || "";
const dataDir = process.env.PGLITE_DATA_DIR || envFile.PGLITE_DATA_DIR || ".open-mcp-data";
const mirrorDir = process.env.OPEN_MCP_BACKUP_MIRROR_DIR || envFile.OPEN_MCP_BACKUP_MIRROR_DIR || "";
const stateDir = core.resolveStateDir({ databaseUrl, pgliteDataDir: dataDir });
const backupDirectory = core.backupDir(stateDir);

if (core.serverHoldsDataDir(stateDir)) {
  const explicitBase = process.env.OPEN_MCP_BASE_URL || envFile.OPEN_MCP_BASE_URL || "";
  const port = process.env.PORT || envFile.PORT || "3000";
  const baseUrl = (explicitBase || `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const admin = process.env.ADMIN_TOKEN || envFile.ADMIN_TOKEN || process.env.ADMIN_PASSWORD || envFile.ADMIN_PASSWORD || "";
  if (!admin) {
    console.error("The server is running. Set ADMIN_PASSWORD or ADMIN_TOKEN so pnpm run backup can call the backup API.");
    process.exit(1);
  }
  const res = await fetch(`${baseUrl}/api/backups`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${admin}`,
    },
    body: "{}",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(body.error || `Backup API failed (${res.status})`);
    process.exit(1);
  }
  console.log(JSON.stringify(body.backup ?? body, null, 2));
  process.exit(0);
}

const db = await core.createDbClient({
  databaseUrl: databaseUrl || undefined,
  pgliteDataDir: dataDir,
});

try {
  await core.prepareDatabase({
    db,
    migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
    stateDir,
    backupDir: backupDirectory,
    hookKey,
    mirrorDir,
  });
  const manager = new core.BackupManager({
    db,
    stateDir,
    backupDir: backupDirectory,
    hookKey,
    mirrorDir,
  });
  const backup = await manager.create("manual");
  console.log(JSON.stringify(backup, null, 2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
} finally {
  await db.close();
}
