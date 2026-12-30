import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { DbClient } from "./db.js";
import {
  denylistHas,
  durableWriteJson,
  ensureDenylist,
  hookKeyId,
  readDenylist,
  readMirrorAsync,
  unionDenylist,
  usableHookKey,
  writeDenylist,
  type DenylistEntry,
  type DenylistFile,
} from "./denylist.js";

export const BACKUP_REASONS = [
  "scheduled",
  "manual",
  "pre_reset",
  "pre_delete",
  "pre_migration",
  "pre_restore",
] as const;

export type BackupReasonName = (typeof BACKUP_REASONS)[number];

export interface BackupHeader {
  format: "open-mcp-backup";
  version: 1;
  key_id: string;
  install_id: string;
  created_at: string;
  reason: string;
  scope?: "board" | "space";
  space_id?: string;
  nonce: string;
  tag: string;
  ciphertext: string;
}

export interface BackupSnapshot {
  installId: string;
  denylist: DenylistFile;
  tables: Record<string, Record<string, unknown>[]>;
}

export function assertBackupSnapshot(value: unknown): BackupSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Backup snapshot is malformed.");
  }
  const snapshot = value as BackupSnapshot;
  if (typeof snapshot.installId !== "string" || !snapshot.installId.trim()) {
    throw new Error("Backup snapshot is missing an install id.");
  }
  if (!snapshot.denylist || typeof snapshot.denylist !== "object" || Array.isArray(snapshot.denylist)) {
    throw new Error("Backup snapshot denylist is malformed.");
  }
  if (!Array.isArray(snapshot.denylist.entries)) {
    throw new Error("Backup snapshot denylist entries are malformed.");
  }
  if (!snapshot.tables || typeof snapshot.tables !== "object" || Array.isArray(snapshot.tables)) {
    throw new Error("Backup snapshot tables are malformed.");
  }
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(table)) {
      throw new Error("Backup snapshot has an unsafe table name.");
    }
    if (!Array.isArray(rows)) {
      throw new Error(`Backup table ${table} is malformed.`);
    }
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error(`Backup table ${table} has a malformed row.`);
      }
      for (const column of Object.keys(row)) {
        if (!/^[a-z_][a-z0-9_]*$/i.test(column)) {
          throw new Error(`Backup table ${table} has an unsafe column name.`);
        }
      }
    }
  }
  return snapshot;
}

export const BACKUP_MIRROR_TIMEOUT_MS = 1500;

/** Admin auth tables stay on the live install. Snapshots, restore, and schema checks skip them. */
export const BACKUP_SKIP_TABLES = new Set([
  "admin_password",
  "admin_sessions",
  "admin_setup_codes",
  "admin_setup_grants",
]);

const SKIP_TABLES = BACKUP_SKIP_TABLES;

function deriveKey(hookKey: string): Buffer {
  return Buffer.from(hkdfSync("sha256", hookKey, Buffer.alloc(0), "open-mcp-backup-v1", 32));
}

function backupAad(header: Pick<BackupHeader, "format" | "version" | "key_id" | "install_id" | "created_at" | "reason" | "scope" | "space_id">): Buffer {
  const payload: Record<string, unknown> = {
    format: header.format,
    version: header.version,
    key_id: header.key_id,
    install_id: header.install_id,
    created_at: header.created_at,
    reason: header.reason,
  };
  if (header.scope) {
    payload.scope = header.scope;
    payload.space_id = header.space_id ?? "";
  }
  return Buffer.from(JSON.stringify(payload), "utf8");
}

export function encryptBackup(
  snapshot: BackupSnapshot,
  hookKey: string,
  reason: string,
  scope: "board" | "space" = "board",
  spaceId = "",
): BackupHeader {
  const key = usableHookKey(hookKey);
  const nonce = randomBytes(12);
  const headerBase = {
    format: "open-mcp-backup" as const,
    version: 1 as const,
    key_id: hookKeyId(key),
    install_id: snapshot.installId,
    created_at: new Date().toISOString(),
    reason,
    scope,
    space_id: spaceId,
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
      const snapshot = assertBackupSnapshot(JSON.parse(plain));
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
    if (tx.driver === "postgres") {
      await tx.query("set transaction isolation level repeatable read");
    }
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

export function isBackupReason(reason: string): reason is BackupReasonName {
  return (BACKUP_REASONS as readonly string[]).includes(reason);
}

export function isIsoTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

export function backupFilename(createdAt: string, reason: string): string {
  if (!isIsoTimestamp(createdAt)) throw new Error("Backup created_at must be a valid ISO timestamp.");
  if (!isBackupReason(reason)) throw new Error("Backup reason is not recognized.");
  const stamp = createdAt.replace(/[:.]/g, "-");
  if (!/^[0-9TZ-]+$/.test(stamp)) throw new Error("Backup filename is unsafe.");
  return `${stamp}-${reason}.json`;
}

export function resolveBackupPath(backupDir: string, filename: string): string {
  if (!filename || filename !== filename.trim()) throw new Error("Backup filename is unsafe.");
  if (filename.includes("/") || filename.includes("\\") || filename.includes(":") || filename.includes("..")) {
    throw new Error("Backup filename is unsafe.");
  }
  if (!/^[A-Za-z0-9._-]+\.json$/.test(filename)) throw new Error("Backup filename is unsafe.");
  const root = resolve(backupDir);
  const resolved = resolve(root, filename);
  if (dirname(resolved) !== root) throw new Error("Backup path is outside the backup directory.");
  return resolved;
}

export function resolveBackupTempPath(backupDir: string, filename: string): string {
  if (!filename || filename !== filename.trim()) throw new Error("Backup filename is unsafe.");
  if (filename.includes("/") || filename.includes("\\") || filename.includes(":") || filename.includes("..")) {
    throw new Error("Backup filename is unsafe.");
  }
  if (!/^[A-Za-z0-9._-]+\.tmp$/.test(filename)) throw new Error("Backup filename is unsafe.");
  const root = resolve(backupDir);
  const resolved = resolve(root, filename);
  if (dirname(resolved) !== root) throw new Error("Backup path is outside the backup directory.");
  return resolved;
}

export async function withBackupTimeout<T>(work: Promise<T>, timeoutMs = BACKUP_MIRROR_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function canonicalBackupContent(header: BackupHeader, hookKey: string): string {
  const snapshot = decryptBackup(header, hookKey);
  return JSON.stringify({
    installId: snapshot.installId,
    createdAt: header.created_at,
    reason: header.reason,
    scope: header.scope ?? "board",
    spaceId: header.space_id ?? "",
    denylist: snapshot.denylist,
    tables: snapshot.tables,
  });
}

export async function writeBackupDetailed(options: {
  db: DbClient;
  stateDir: string;
  backupDir: string;
  hookKey: string;
  reason: string;
  mirrorDir?: string;
  scope?: "board" | "space";
  spaceId?: string;
}): Promise<WriteBackupResult> {
  const snapshot = await snapshotDatabase(options.db, options.stateDir);
  const header = encryptBackup(
    snapshot,
    options.hookKey,
    options.reason,
    options.scope ?? "board",
    options.spaceId ?? "",
  );
  mkdirSync(options.backupDir, { recursive: true });
  const filename = backupFilename(header.created_at, options.reason);
  const file = resolveBackupPath(options.backupDir, filename);
  durableWriteJson(file, header);
  let mirrorCopied = false;
  let mirrorError = "";
  if (options.mirrorDir?.trim()) {
    try {
      await writeMirrorBackup(options.mirrorDir, filename, header);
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
  scope?: "board" | "space";
  spaceId?: string;
}): Promise<string> {
  return (await writeBackupDetailed(options)).path;
}

export function parseBackupHeader(value: unknown): BackupHeader {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Backup body must be an object.");
  }
  const parsed = value as BackupHeader;
  if (parsed.format !== "open-mcp-backup" || parsed.version !== 1) {
    throw new Error("Not an open-mcp backup");
  }
  if (!isIsoTimestamp(String(parsed.created_at ?? ""))) {
    throw new Error("Backup created_at must be a valid ISO timestamp.");
  }
  if (!isBackupReason(String(parsed.reason ?? ""))) {
    throw new Error("Backup reason is not recognized.");
  }
  if (parsed.scope && parsed.scope !== "board" && parsed.scope !== "space") {
    throw new Error("Backup scope is not recognized.");
  }
  return parsed;
}

export function parseBackupBytes(bytes: Buffer): BackupHeader {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("Uploaded file is not valid JSON.");
  }
  return parseBackupHeader(parsed);
}

export function readBackupFile(path: string): BackupHeader {
  return parseBackupHeader(JSON.parse(readFileSync(path, "utf8")));
}

export async function readBackupFileAsync(path: string, timeoutMs = BACKUP_MIRROR_TIMEOUT_MS): Promise<BackupHeader> {
  const bytes = await withBackupTimeout(readFile(path), timeoutMs);
  return parseBackupBytes(bytes);
}

export async function writeMirrorBackup(
  mirrorDir: string,
  filename: string,
  header: BackupHeader,
  timeoutMs = BACKUP_MIRROR_TIMEOUT_MS,
): Promise<void> {
  const dest = resolveBackupPath(mirrorDir, filename);
  await withBackupTimeout((async () => {
    await mkdir(mirrorDir, { recursive: true });
    await writeFile(dest, `${JSON.stringify(header, null, 2)}\n`, { mode: 0o600 });
  })(), timeoutMs);
}

export async function listBackupFilesAsync(
  backupDir: string,
  timeoutMs = BACKUP_MIRROR_TIMEOUT_MS,
): Promise<string[]> {
  try {
    const info = await withBackupTimeout(stat(backupDir), timeoutMs);
    if (!info.isDirectory()) return [];
  } catch (err) {
    if (err instanceof Error && err.message === "timeout") throw err;
    return [];
  }
  const names = await withBackupTimeout(readdir(backupDir), timeoutMs);
  const files: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name === "backup-index.json") continue;
    const path = join(backupDir, name);
    const fileInfo = await withBackupTimeout(stat(path), timeoutMs);
    if (fileInfo.isFile()) files.push(path);
  }
  return files;
}

export interface PreviewKey {
  id: string;
  label: string;
  prefix: string;
}

export interface RestorePreview {
  path: "same-install" | "disaster";
  warning: string;
  inactiveKeys: boolean;
  revoked: DenylistEntry[];
  stayRevoked: PreviewKey[];
  becomeActive: PreviewKey[];
  heldDeliveries: number;
  counts: Record<string, number>;
  schemaCompatible: boolean;
  restoreBlocked: string;
}

export function publicRestorePreview(preview: RestorePreview): Omit<RestorePreview, "revoked"> {
  const { revoked: _revoked, ...safe } = preview;
  return safe;
}

const LIVE_RESTORE_BLOCKED =
  "This backup does not match the current Board schema. Restore it with the CLI rollback path in the server log, not from the live UI.";
const LIVE_RESTORE_UNKNOWN =
  "This backup includes a migration or table that this Board does not know. Live restore is refused.";

async function currentMigrationIds(db: DbClient): Promise<string[]> {
  try {
    const res = await db.query<{ id: string }>("select id from open_mcp_migrations order by id");
    return res.rows.map((row) => row.id);
  } catch {
    return [];
  }
}

async function schemaCompatibility(db: DbClient, snapshot: BackupSnapshot): Promise<{ schemaCompatible: boolean; restoreBlocked: string }> {
  const currentMigrations = await currentMigrationIds(db);
  const backupMigrations = (snapshot.tables.open_mcp_migrations ?? []).map((row) => String(row.id ?? "")).filter(Boolean);
  const currentTables = await listTables(db);
  const backupTables = new Set(Object.keys(snapshot.tables));
  const missingMigration = currentMigrations.some((id) => !backupMigrations.includes(id));
  const missingTable = currentTables.some((table) => table !== "backup_catalog" && !SKIP_TABLES.has(table) && !backupTables.has(table));
  const unknownMigration = backupMigrations.some((id) => !currentMigrations.includes(id));
  const unknownTable = [...backupTables].some((table) => table !== "backup_catalog" && !SKIP_TABLES.has(table) && !currentTables.includes(table));
  if (unknownMigration || unknownTable) {
    return { schemaCompatible: false, restoreBlocked: LIVE_RESTORE_UNKNOWN };
  }
  if (missingMigration || missingTable) {
    return { schemaCompatible: false, restoreBlocked: LIVE_RESTORE_BLOCKED };
  }
  return { schemaCompatible: true, restoreBlocked: "" };
}

function previewKeys(snapshot: BackupSnapshot, revoked: DenylistEntry[], inactiveKeys: boolean): {
  stayRevoked: PreviewKey[];
  becomeActive: PreviewKey[];
} {
  const stayRevoked: PreviewKey[] = [];
  const becomeActive: PreviewKey[] = [];
  for (const row of snapshot.tables.mcp_keys ?? []) {
    const key: PreviewKey = {
      id: String(row.id ?? ""),
      label: String(row.label ?? ""),
      prefix: String(row.token_prefix ?? ""),
    };
    const listed = revoked.some((entry) => entry.id === key.id || entry.tokenHash === String(row.token_hash ?? ""));
    if (inactiveKeys || listed || row.status === "revoked") stayRevoked.push(key);
    else becomeActive.push(key);
  }
  return { stayRevoked, becomeActive };
}

function snapshotCounts(snapshot: BackupSnapshot): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    counts[table] = rows.length;
  }
  return counts;
}

function heldDeliveryCount(snapshot: BackupSnapshot): number {
  return (snapshot.tables.webhook_deliveries ?? []).filter((row) => row.status === "pending" || row.status === "retrying").length;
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
  const schema = await schemaCompatibility(options.db, snapshot);
  if (sameInstall && local) {
    const revoked = unionDenylist([...local.entries, ...snapshot.denylist.entries, ...dbRevoked]);
    const mirrorDir = options.mirrorDir?.trim() || process.env.OPEN_MCP_BACKUP_MIRROR_DIR?.trim();
    let mirrorReadable = true;
    if (mirrorDir) {
      try {
        mirrorReadable = Boolean(await readMirrorAsync(mirrorDir, options.hookKey));
      } catch {
        mirrorReadable = false;
      }
    }
    const warning = mirrorDir && !mirrorReadable
      ? "Revocation mirror unavailable. Restore used the local list."
      : "";
    const keys = previewKeys(snapshot, revoked, false);
    return {
      path: "same-install",
      warning,
      inactiveKeys: false,
      revoked,
      ...keys,
      heldDeliveries: heldDeliveryCount(snapshot),
      counts: snapshotCounts(snapshot),
      ...schema,
    };
  }
  const mirrorDir = options.mirrorDir?.trim() || process.env.OPEN_MCP_BACKUP_MIRROR_DIR?.trim();
  let mirror: DenylistFile | null = null;
  if (mirrorDir) {
    try {
      mirror = await readMirrorAsync(mirrorDir, options.hookKey);
    } catch {
      mirror = null;
    }
  }
  const backupEntries = snapshot.denylist?.entries ?? revokedRows(snapshot);
  const revoked = unionDenylist([
    ...(local?.entries ?? []),
    ...dbRevoked,
    ...(mirror?.entries ?? []),
    ...backupEntries,
  ]);
  const trusted = Boolean(mirrorDir && mirror);
  const inactiveKeys = !trusted;
  const keys = previewKeys(snapshot, revoked, inactiveKeys);
  return {
    path: "disaster",
    warning: trusted ? "" : "No trusted revocation list. Restored keys stay inactive unless confirmed.",
    inactiveKeys,
    revoked,
    ...keys,
    heldDeliveries: heldDeliveryCount(snapshot),
    counts: snapshotCounts(snapshot),
    ...schema,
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
  live?: boolean;
}): Promise<RestorePreview> {
  const preview = await previewRestore(options);
  if (options.live && !preview.schemaCompatible) {
    throw new Error(preview.restoreBlocked);
  }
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
    const tables = Object.keys(snapshot.tables).filter((table) => !SKIP_TABLES.has(table));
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
  try {
    if (!statSync(backupDir).isDirectory()) return [];
    return readdirSync(backupDir)
      .filter((name) => name.endsWith(".json") && name !== "backup-index.json")
      .map((name) => join(backupDir, name))
      .filter((path) => statSync(path).isFile());
  } catch {
    return [];
  }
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
