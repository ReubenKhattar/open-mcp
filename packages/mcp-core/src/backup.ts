import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DbClient } from "./db.js";
import {
  denylistHas,
  durableWriteJson,
  ensureDenylist,
  hookKeyId,
  readDenylist,
  readMirror,
  unionDenylist,
  usableHookKey,
  writeDenylist,
  type DenylistEntry,
  type DenylistFile,
} from "./denylist.js";

export interface BackupHeader {
  format: "open-mcp-backup";
  version: 1;
  key_id: string;
  install_id: string;
  created_at: string;
  reason: string;
  nonce: string;
  tag: string;
  ciphertext: string;
}

export interface BackupSnapshot {
  installId: string;
  denylist: DenylistFile;
  tables: Record<string, Record<string, unknown>[]>;
}

const SKIP_TABLES = new Set<string>();

function deriveKey(hookKey: string): Buffer {
  return Buffer.from(hkdfSync("sha256", hookKey, Buffer.alloc(0), "open-mcp-backup-v1", 32));
}

function backupAad(header: Pick<BackupHeader, "format" | "version" | "key_id" | "install_id" | "created_at" | "reason">): Buffer {
  return Buffer.from(JSON.stringify({
    format: header.format,
    version: header.version,
    key_id: header.key_id,
    install_id: header.install_id,
    created_at: header.created_at,
    reason: header.reason,
  }), "utf8");
}

export function encryptBackup(snapshot: BackupSnapshot, hookKey: string, reason: string): BackupHeader {
  const key = usableHookKey(hookKey);
  const nonce = randomBytes(12);
  const headerBase = {
    format: "open-mcp-backup" as const,
    version: 1 as const,
    key_id: hookKeyId(key),
    install_id: snapshot.installId,
    created_at: new Date().toISOString(),
    reason,
  };
  const cipher = createCipheriv("aes-256-gcm", deriveKey(key), nonce);
  cipher.setAAD(backupAad(headerBase));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(snapshot), "utf8"), cipher.final()]);
  return {
    ...headerBase,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptBackup(header: BackupHeader, hookKey: string): BackupSnapshot {
  const candidates = [hookKey, process.env.OPEN_MCP_HOOK_KEY_PREVIOUS?.trim()].filter((item): item is string => Boolean(item));
  let lastError: unknown;
  for (const candidate of candidates) {
    if (hookKeyId(candidate) !== header.key_id) continue;
    try {
      const decipher = createDecipheriv("aes-256-gcm", deriveKey(candidate), Buffer.from(header.nonce, "base64"));
      decipher.setAAD(backupAad(header));
      decipher.setAuthTag(Buffer.from(header.tag, "base64"));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(header.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
      const snapshot = JSON.parse(plain) as BackupSnapshot;
      if (snapshot.installId !== header.install_id) {
        throw new Error("Backup header install_id does not match the decrypted snapshot");
      }
      if (snapshot.denylist?.installId && snapshot.denylist.installId !== snapshot.installId) {
        throw new Error("Backup denylist install id does not match the decrypted snapshot");
      }
      return snapshot;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(lastError instanceof Error ? `Backup decrypt failed: ${lastError.message}` : "Backup decrypt failed");
}

async function listTables(db: DbClient): Promise<string[]> {
  const res = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name`,
  );
  return res.rows.map((row) => row.table_name).filter((name) => !SKIP_TABLES.has(name));
}

export async function snapshotDatabase(db: DbClient, stateDir: string): Promise<BackupSnapshot> {
  return db.withTransaction(async (tx) => {
    const denylist = readDenylist(stateDir);
    if (!denylist) throw new Error("Revoked-key denylist is missing or unreadable");
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const table of await listTables(tx)) {
      const rows = await tx.query<Record<string, unknown>>(`select * from ${quoteIdent(table)}`);
      tables[table] = rows.rows;
    }
    return { installId: denylist.installId, denylist, tables };
  });
}

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Unsafe table name: ${name}`);
  return `"${name}"`;
}

export interface WriteBackupResult {
  path: string;
  filename: string;
  mirrorCopied: boolean;
  mirrorError: string;
}

export function backupFilename(createdAt: string, reason: string): string {
  return `${createdAt.replace(/[:.]/g, "-")}-${reason}.json`;
}

export async function writeBackupDetailed(options: {
  db: DbClient;
  stateDir: string;
  backupDir: string;
  hookKey: string;
  reason: string;
  mirrorDir?: string;
}): Promise<WriteBackupResult> {
  const snapshot = await snapshotDatabase(options.db, options.stateDir);
  const header = encryptBackup(snapshot, options.hookKey, options.reason);
  mkdirSync(options.backupDir, { recursive: true });
  const filename = backupFilename(header.created_at, options.reason);
  const file = join(options.backupDir, filename);
  durableWriteJson(file, header);
  let mirrorCopied = false;
  let mirrorError = "";
  if (options.mirrorDir?.trim()) {
    try {
      mkdirSync(options.mirrorDir, { recursive: true });
      durableWriteJson(join(options.mirrorDir, filename), header);
      mirrorCopied = true;
    } catch (err) {
      // Local backup stays. Mirror failure is reported by the caller.
      mirrorError = err instanceof Error ? err.message : String(err);
    }
  }
  return { path: file, filename, mirrorCopied, mirrorError };
}

export async function writeBackup(options: {
  db: DbClient;
  stateDir: string;
  backupDir: string;
  hookKey: string;
  reason: string;
  mirrorDir?: string;
}): Promise<string> {
  return (await writeBackupDetailed(options)).path;
}

export function readBackupFile(path: string): BackupHeader {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as BackupHeader;
  if (parsed.format !== "open-mcp-backup" || parsed.version !== 1) {
    throw new Error("Not an open-mcp backup");
  }
  return parsed;
}

export interface RestorePreview {
  path: "same-install" | "disaster";
  warning: string;
  inactiveKeys: boolean;
  revoked: DenylistEntry[];
}

export async function previewRestore(options: {
  db: DbClient;
  stateDir: string;
  backupPath: string;
  hookKey: string;
  mirrorDir?: string;
}): Promise<RestorePreview> {
  const header = readBackupFile(options.backupPath);
  const snapshot = decryptBackup(header, options.hookKey);
  const local = readDenylist(options.stateDir);
  const sameInstall = Boolean(local && snapshot.installId && local.installId === snapshot.installId);
  const dbRevoked = await currentRevocations(options.db);
  if (sameInstall && local) {
    const revoked = unionDenylist([...local.entries, ...snapshot.denylist.entries, ...dbRevoked]);
    const mirrorDir = options.mirrorDir?.trim() || process.env.OPEN_MCP_BACKUP_MIRROR_DIR?.trim();
    const warning = mirrorDir && !readMirror(mirrorDir, options.hookKey)
      ? "Revocation mirror unavailable. Restore used the local list."
      : "";
    return { path: "same-install", warning, inactiveKeys: false, revoked };
  }
  const mirrorDir = options.mirrorDir?.trim() || process.env.OPEN_MCP_BACKUP_MIRROR_DIR?.trim();
  const mirror = mirrorDir ? readMirror(mirrorDir, options.hookKey) : null;
  const backupEntries = snapshot.denylist?.entries ?? revokedRows(snapshot);
  const revoked = unionDenylist([
    ...(local?.entries ?? []),
    ...dbRevoked,
    ...(mirror?.entries ?? []),
    ...backupEntries,
  ]);
  const trusted = Boolean(mirrorDir && mirror);
  return {
    path: "disaster",
    warning: trusted ? "" : "No trusted revocation list. Restored keys stay inactive unless confirmed.",
    inactiveKeys: !trusted,
    revoked,
  };
}

function revokedRows(snapshot: BackupSnapshot): DenylistEntry[] {
  const rows = snapshot.tables.mcp_keys ?? [];
  return rows
    .filter((row) => row.status === "revoked")
    .map((row) => ({ id: String(row.id), tokenHash: String(row.token_hash ?? "") }));
}

async function databaseHasRestorableData(db: DbClient): Promise<boolean> {
  return !(await databaseLooksFresh(db));
}

async function currentRevocations(db: DbClient): Promise<DenylistEntry[]> {
  try {
    const res = await db.query<{ id: string; token_hash: string }>(
      "select id, token_hash from mcp_keys where status = 'revoked'",
    );
    return res.rows.map((row) => ({ id: row.id, tokenHash: row.token_hash }));
  } catch {
    return [];
  }
}

async function currentRevocationsOrEmpty(db: DbClient): Promise<DenylistEntry[]> {
  return currentRevocations(db);
}

async function databaseLooksFresh(db: DbClient): Promise<boolean> {
  const tables = await listTables(db);
  for (const table of tables) {
    if (table === "open_mcp_migrations") continue;
    const rows = await db.query(`select 1 as present from ${quoteIdent(table)} limit 1`);
    if (rows.rows.length) return false;
  }
  return true;
}

async function resetOwnedSequences(tx: DbClient): Promise<void> {
  const serials = await tx.query<{ table_name: string; column_name: string; seq_name: string | null }>(
    `select c.relname as table_name,
            a.attname as column_name,
            pg_get_serial_sequence(quote_ident(n.nspname) || '.' || quote_ident(c.relname), a.attname) as seq_name
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid
      where n.nspname = 'public'
        and c.relkind = 'r'
        and a.attnum > 0
        and not a.attisdropped`,
  );
  for (const row of serials.rows) {
    if (!row.seq_name) continue;
    const maxRes = await tx.query<{ max: string | number | null }>(
      `select max(${quoteIdent(row.column_name)}) as max from ${quoteIdent(row.table_name)}`,
    );
    const max = maxRes.rows[0]?.max;
    if (max == null) {
      await tx.query("select setval($1::regclass, 1, false)", [row.seq_name]);
    } else {
      await tx.query("select setval($1::regclass, $2::bigint, true)", [row.seq_name, max]);
    }
  }
}

export async function restoreBackup(options: {
  db: DbClient;
  stateDir: string;
  backupPath: string;
  backupDir?: string;
  hookKey: string;
  mirrorDir?: string;
  keepKeysInactive?: boolean;
  revokeAllRestoredKeys?: boolean;
  rollbackPreV2?: boolean;
}): Promise<RestorePreview> {
  const preview = await previewRestore(options);
  if (preview.inactiveKeys && !options.keepKeysInactive && !options.revokeAllRestoredKeys) {
    throw new Error("Disaster restore needs --keep-keys-inactive or --revoke-all-restored-keys");
  }
  const localBefore = readDenylist(options.stateDir);
  if (!localBefore) {
    ensureDenylist(options.stateDir, await currentRevocationsOrEmpty(options.db), await databaseLooksFresh(options.db));
  }
  const { backupDir } = await import("./state-dir.js");
  try {
    await writeBackup({
      db: options.db,
      stateDir: options.stateDir,
      backupDir: options.backupDir?.trim() || backupDir(options.stateDir),
      hookKey: options.hookKey,
      reason: "pre_restore",
      mirrorDir: options.mirrorDir,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Pre-restore backup failed: ${message}`);
  }
  const header = readBackupFile(options.backupPath);
  const snapshot = decryptBackup(header, options.hookKey);
  const local = readDenylist(options.stateDir);
  const installId = local?.installId || snapshot.installId;

  await options.db.withTransaction(async (tx) => {
    const tables = Object.keys(snapshot.tables);
    for (const table of tables) {
      await tx.query(`delete from ${quoteIdent(table)}`);
    }
    for (const table of tables) {
      for (const row of snapshot.tables[table] ?? []) {
        const columns = Object.keys(row);
        if (!columns.length) continue;
        const params = columns.map((_, index) => `$${index + 1}`);
        await tx.query(
          `insert into ${quoteIdent(table)} (${columns.map(quoteIdent).join(", ")}) values (${params.join(", ")})`,
          columns.map((column) => row[column]),
        );
      }
    }
    await resetOwnedSequences(tx);
    const keys = await tx.query<{ id: string; token_hash: string; status: string }>(
      "select id, token_hash, status from mcp_keys",
    );
    for (const key of keys.rows) {
      const listed = preview.revoked.some((entry) => entry.id === key.id || entry.tokenHash === key.token_hash);
      const forceInactive = preview.inactiveKeys && !options.revokeAllRestoredKeys;
      const revokeAll = preview.inactiveKeys && options.revokeAllRestoredKeys;
      if (listed || forceInactive || revokeAll || (preview.inactiveKeys && options.keepKeysInactive)) {
        await tx.query("update mcp_keys set status = 'revoked', revoked_at = coalesce(revoked_at, now()) where id = $1", [key.id]);
      }
    }
    const deliveryTable = await tx.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_name = 'webhook_deliveries'`,
    );
    if (deliveryTable.rows.length) {
      const undelivered = options.rollbackPreV2 ? "dead" : "held";
      const reason = options.rollbackPreV2 ? "held_for_replay" : "";
      await tx.query(
        `update webhook_deliveries
            set status = $1,
                dead_reason = case when $1 = 'dead' then $2 else dead_reason end,
                next_attempt_at = null
          where status in ('pending', 'retrying')`,
        [undelivered, reason],
      );
    }
  });

  const saved: DenylistFile = {
    version: 1,
    installId,
    entries: preview.inactiveKeys && options.revokeAllRestoredKeys
      ? unionDenylist([
          ...preview.revoked,
          ...((snapshot.tables.mcp_keys ?? []).map((row) => ({ id: String(row.id), tokenHash: String(row.token_hash ?? "") }))),
        ])
      : preview.revoked,
  };
  if (preview.path === "disaster" || !local) writeDenylist(options.stateDir, saved);
  else writeDenylist(options.stateDir, { ...local, entries: unionDenylist([...local.entries, ...preview.revoked]) });
  return preview;
}

export async function prepareDatabase(options: {
  db: DbClient;
  migrations: { id: string; sql: string }[];
  stateDir: string;
  backupDir: string;
  hookKey?: string;
  mirrorDir?: string;
}): Promise<{ backupPath: string | null }> {
  const { pendingMigrationIds, runMigrations } = await import("./db.js");
  let revoked: DenylistEntry[] = [];
  let fresh = true;
  try {
    const rows = await options.db.query<{ id: string; token_hash: string }>(
      "select id, token_hash from mcp_keys where status = 'revoked'",
    );
    revoked = rows.rows.map((row) => ({ id: row.id, tokenHash: row.token_hash }));
  } catch {
    revoked = [];
  }
  try {
    const notes = await options.db.query<{ count: string }>("select count(*)::text as count from board_notes");
    const keys = await options.db.query<{ count: string }>("select count(*)::text as count from mcp_keys");
    fresh = Number(notes.rows[0]?.count ?? 0) === 0 && Number(keys.rows[0]?.count ?? 0) === 0;
  } catch {
    fresh = revoked.length === 0;
  }
  ensureDenylist(options.stateDir, revoked, fresh);
  const pending = await pendingMigrationIds(options.db, options.migrations);
  let backupPath: string | null = null;
  // An empty database has nothing to restore, so skip the pre-migration snapshot.
  if (pending.length && (await databaseHasRestorableData(options.db))) {
    backupPath = await writeBackup({
      db: options.db,
      stateDir: options.stateDir,
      backupDir: options.backupDir,
      hookKey: usableHookKey(options.hookKey),
      reason: "pre_migration",
      mirrorDir: options.mirrorDir,
    });
  }
  try {
    await runMigrations(options.db, options.migrations);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Migration failed: ${message}. Backup: ${backupPath ?? "none"}`);
  }
  return { backupPath };
}

export function listBackupFiles(backupDir: string): string[] {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((name) => name.endsWith(".json") && name !== "backup-index.json")
    .map((name) => join(backupDir, name))
    .filter((path) => statSync(path).isFile());
}

export function serverLockPath(stateDir: string): string {
  return join(stateDir, "server.lock");
}

export function serverHoldsDataDir(stateDir: string): boolean {
  const path = serverLockPath(stateDir);
  if (!existsSync(path)) return false;
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return true;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export { denylistHas, ensureDenylist };
