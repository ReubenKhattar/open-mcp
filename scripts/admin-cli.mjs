#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function missingDatabaseMessage(dataDir, reason) {
  return [
    reason,
    `Resolved data directory: ${dataDir}`,
    "Admin commands use the same data directory as the Board server.",
    "Relative PGLITE_DATA_DIR values resolve against apps/server, matching pnpm start.",
    "Set PGLITE_DATA_DIR to the server data directory, or start the server once so it can create that directory.",
    "These commands never create a database.",
  ].join("\n");
}

async function assertMigratedDatabase(db, dataDir) {
  try {
    const rows = await db.query("select id from open_mcp_migrations limit 1");
    if (!rows.rows.length) {
      throw new Error(missingDatabaseMessage(dataDir, "The database has no migrations applied."));
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("Resolved data directory:")) throw err;
    throw new Error(missingDatabaseMessage(dataDir, "The database has no migrations applied."));
  }
}

export async function openAdminCliDb() {
  const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
  core.loadServerEnvFiles(process.env);
  const hookKey = process.env.OPEN_MCP_HOOK_KEY || "";
  const databaseUrl = process.env.DATABASE_URL || "";
  const dataDir = core.resolvePgliteDataDir(process.env);
  const stateDir = core.resolveStateDir({ databaseUrl, pgliteDataDir: dataDir });
  const printedDir = databaseUrl ? stateDir : dataDir;
  console.log(`Data directory: ${printedDir}`);

  if (core.serverHoldsDataDir(stateDir)) {
    throw new Error("Stop the server before running this admin command. The data directory is locked.");
  }

  if (!databaseUrl) {
    if (dataDir === "memory://") {
      throw new Error(missingDatabaseMessage(dataDir, "Admin commands cannot open an in-memory database."));
    }
    if (!existsSync(dataDir)) {
      throw new Error(missingDatabaseMessage(dataDir, "The data directory does not exist."));
    }
    if (!existsSync(join(dataDir, "PG_VERSION"))) {
      throw new Error(missingDatabaseMessage(dataDir, "The data directory exists but is not an initialized Board database."));
    }
  }

  const db = await core.createDbClient({
    databaseUrl: databaseUrl || undefined,
    pgliteDataDir: dataDir,
  });
  try {
    await assertMigratedDatabase(db, printedDir);
  } catch (err) {
    await db.close();
    throw err;
  }
  return { core, db, store: new core.AdminStore(db), dataDir: printedDir, hookKey };
}
