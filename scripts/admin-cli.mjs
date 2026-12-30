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

export async function openAdminCliDb() {
  const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
  const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
  const envFile = readEnvFile(resolve(process.cwd(), ".env"));
  const hookKey = process.env.OPEN_MCP_HOOK_KEY || envFile.OPEN_MCP_HOOK_KEY || "";
  const databaseUrl = process.env.DATABASE_URL || envFile.DATABASE_URL || "";
  const dataDir = process.env.PGLITE_DATA_DIR || envFile.PGLITE_DATA_DIR || ".open-mcp-data";
  const stateDir = core.resolveStateDir({ databaseUrl, pgliteDataDir: dataDir });
  if (core.serverHoldsDataDir(stateDir)) {
    throw new Error("Stop the server before running this admin command. The data directory is locked.");
  }
  const db = await core.createDbClient({
    databaseUrl: databaseUrl || undefined,
    pgliteDataDir: dataDir,
  });
  await core.prepareDatabase({
    db,
    migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
    stateDir,
    backupDir: core.backupDir(stateDir),
    hookKey,
    mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR || envFile.OPEN_MCP_BACKUP_MIRROR_DIR,
  });
  return { core, db, store: new core.AdminStore(db) };
}
