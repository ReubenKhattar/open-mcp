#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
core.loadServerEnvFiles(process.env);
const hookKey = process.env.OPEN_MCP_HOOK_KEY || "";
const databaseUrl = process.env.DATABASE_URL || "";
const dataDir = core.resolvePgliteDataDir(process.env);
const mirrorDir = process.env.OPEN_MCP_BACKUP_MIRROR_DIR || "";
const stateDir = core.resolveStateDir({ databaseUrl, pgliteDataDir: dataDir });
const backupDirectory = core.backupDir(stateDir);
console.log(`Data directory: ${databaseUrl ? stateDir : dataDir}`);

if (core.serverHoldsDataDir(stateDir)) {
  const explicitBase = process.env.OPEN_MCP_BASE_URL || "";
  const port = process.env.PORT || "3000";
  const baseUrl = (explicitBase || `http://127.0.0.1:${port}`).replace(/\/+$/, "");
  const admin = process.env.ADMIN_TOKEN || process.env.ADMIN_PASSWORD || "";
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

if (!databaseUrl) {
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (!existsSync(dataDir) || !existsSync(join(dataDir, "PG_VERSION"))) {
    console.error(`The data directory does not exist or is not an initialized Board database.\nResolved data directory: ${dataDir}\nSet PGLITE_DATA_DIR to the server data directory. Relative PGLITE_DATA_DIR values resolve against apps/server. This command never creates a database.`);
    process.exit(1);
  }
}

const db = await core.createDbClient({
  databaseUrl: databaseUrl || undefined,
  pgliteDataDir: dataDir,
});

try {
  const rows = await db.query("select id from open_mcp_migrations limit 1");
  if (!rows.rows.length) {
    console.error(`The database has no migrations applied.\nResolved data directory: ${databaseUrl ? stateDir : dataDir}`);
    await db.close();
    process.exit(1);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  await db.close();
  process.exit(1);
}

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
