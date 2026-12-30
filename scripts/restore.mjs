#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return "";
  return process.argv[index + 1] ?? "";
}

function flag(name) {
  return process.argv.includes(name);
}

function readEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

function flagEnabled(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

async function windowsEnv(scope) {
  if (process.platform !== "win32") return "";
  const { execFileSync } = await import("node:child_process");
  try {
    const out = execFileSync("reg", ["query", scope, "/v", "OPEN_MCP_INSECURE_OPEN_ADMIN"], { encoding: "utf8" });
    return out;
  } catch {
    return "";
  }
}

async function rollbackPreflight() {
  const envFile = {
    ...readEnvFile(resolve(ROOT, ".env")),
    ...readEnvFile(resolve(ROOT, "apps/server/.env")),
    ...readEnvFile(resolve(process.cwd(), ".env")),
  };
  const password = process.env.ADMIN_PASSWORD?.trim() || envFile.ADMIN_PASSWORD?.trim();
  const token = process.env.ADMIN_TOKEN?.trim() || envFile.ADMIN_TOKEN?.trim();
  if (!password && !token) {
    console.error("Set ADMIN_PASSWORD or ADMIN_TOKEN before rollback. The previous version cannot use the v2 UI password.");
    process.exit(1);
  }
  const hits = [];
  if (flagEnabled(process.env.OPEN_MCP_INSECURE_OPEN_ADMIN)) {
    hits.push("Unset OPEN_MCP_INSECURE_OPEN_ADMIN in this shell, then rerun rollback.");
  }
  if (flagEnabled(envFile.OPEN_MCP_INSECURE_OPEN_ADMIN)) {
    hits.push("Remove OPEN_MCP_INSECURE_OPEN_ADMIN from .env, then rerun rollback.");
  }
  if (process.platform === "win32") {
    const user = await windowsEnv("HKCU\\Environment");
    const system = await windowsEnv("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
    if (/OPEN_MCP_INSECURE_OPEN_ADMIN/.test(user) && !/0x0|REG_SZ\s+0\s*$/m.test(user)) {
      hits.push("Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the user environment variables, then rerun rollback.");
    }
    if (/OPEN_MCP_INSECURE_OPEN_ADMIN/.test(system)) {
      hits.push("Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the system environment variables, then rerun rollback.");
    }
  }
  for (const file of ["docker-compose.yml", "compose.yml", ".env"]) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    if (file !== ".env" && /OPEN_MCP_INSECURE_OPEN_ADMIN/.test(text)) {
      hits.push("Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the Compose file or its env_file, then rerun rollback.");
    }
  }
  if (hits.length) {
    for (const hit of hits) console.error(hit);
    process.exit(1);
  }
}

const file = arg("--file");
if (!file) {
  console.error("Usage: pnpm run restore -- --file <backup> [--yes] [--keep-keys-inactive] [--revoke-all-restored-keys] [--rollback-pre-v2]");
  process.exit(1);
}

if (flag("--rollback-pre-v2")) await rollbackPreflight();

const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
core.loadServerEnvFiles(process.env);
const hookKey = process.env.OPEN_MCP_HOOK_KEY || "";
const databaseUrl = process.env.DATABASE_URL || "";
const dataDir = core.resolvePgliteDataDir(process.env);
const stateDir = core.resolveStateDir({ databaseUrl, pgliteDataDir: dataDir });
console.log(`Data directory: ${databaseUrl ? stateDir : dataDir}`);

if (core.serverHoldsDataDir(stateDir)) {
  console.error("Refusing restore while the server holds the data directory. Stop the server first.");
  process.exit(1);
}

if (!databaseUrl) {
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
  const preview = await core.previewRestore({
    db,
    stateDir,
    backupPath: resolve(file),
    hookKey,
    mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR,
  });
  console.log(JSON.stringify({ path: preview.path, warning: preview.warning, inactiveKeys: preview.inactiveKeys, revoked: preview.revoked.length }, null, 2));
  const yesIndex = process.argv.indexOf("--yes");
  const yesValue = yesIndex === -1 ? "" : (process.argv[yesIndex + 1] ?? "");
  const confirmed = yesIndex !== -1 && (yesValue === "" || yesValue.startsWith("--"));
  if (!confirmed) {
    console.error("Preview only. Rerun with --yes to restore.");
    process.exit(2);
  }
  await core.restoreBackup({
    db,
    stateDir,
    backupPath: resolve(file),
    backupDir: core.backupDir(stateDir),
    hookKey,
    mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR,
    keepKeysInactive: flag("--keep-keys-inactive"),
    revokeAllRestoredKeys: flag("--revoke-all-restored-keys"),
    rollbackPreV2: flag("--rollback-pre-v2"),
    migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
  });
  let boardReady = false;
  try {
    await db.query("select 1 from note_hooks limit 1");
    boardReady = true;
  } catch {
    boardReady = false;
  }
  if (boardReady && !flag("--rollback-pre-v2")) {
    const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
    const store = new notes.NotesStore(db, {
      hookSecret: hookKey,
      publicUrl: process.env.OPEN_MCP_BASE_URL || process.env.OPEN_MCP_PUBLIC_URL || process.env.PUBLIC_URL || "",
      globalWebhookUrl: process.env.OPEN_MCP_WEBHOOK_URL || "",
      startQueueWorker: false,
    });
    try {
      await store.afterBackupRestore();
    } finally {
      await store.close();
    }
  }
  if (flag("--rollback-pre-v2")) {
    await db.query("drop index if exists webhook_deliveries_space_due_idx");
    await db.query("alter table if exists directory_members drop column if exists webhook_signing_secret_previous_encrypted");
    await db.query("alter table if exists directory_members drop column if exists webhook_signing_rotated_at");
    await db.query("alter table if exists directory_members drop column if exists webhook_enabled");
    await db.query("alter table if exists assignment_groups drop column if exists webhook_signing_secret_previous_enc");
    await db.query("alter table if exists assignment_groups drop column if exists webhook_signing_rotated_at");
    await db.query("alter table if exists assignment_groups drop column if exists webhook_enabled");
    await db.query("alter table if exists note_hooks drop column if exists signing_secret_previous_enc");
    await db.query("alter table if exists note_hooks drop column if exists signing_rotated_at");
    await db.query("alter table if exists note_hooks drop column if exists enabled");
    await db.query("delete from open_mcp_migrations where id = 'notes_0013_webhook_space'");
  }
  console.log("Restore complete.");
} finally {
  await db.close();
}
