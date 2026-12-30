import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, stat, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  BACKUP_MIRROR_TIMEOUT_MS,
  backupFilename,
  canonicalBackupContent,
  decryptBackup,
  listBackupFiles,
  listBackupFilesAsync,
  BackupError,
  parseBackupBytes,
  previewRestore,
  publicRestorePreview,
  readBackupFile,
  readBackupFileAsync,
  resolveBackupPath,
  resolveBackupTempPath,
  restoreBackup,
  schemaRestoreError,
  withBackupTimeout,
  writeBackupDetailed,
  writeMirrorBackup,
  type BackupHeader,
  type RestorePreview,
} from "./backup.js";
import type { DbClient } from "./db.js";
import { durableWriteJson, usableHookKey } from "./denylist.js";
import type { McpToolModule, McpToolResult } from "./types.js";

export const BACKUP_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const AWAITING_RESTORE_TTL_MS = 24 * 60 * 60 * 1000;
export const PROTECTED_BACKUP_REASONS = ["pre_reset", "pre_delete", "pre_migration"] as const;
export { BACKUP_REASONS } from "./backup.js";

export type BackupReason = "scheduled" | "manual" | "pre_reset" | "pre_delete" | "pre_migration" | "pre_restore";
export type BackupInterval = "off" | "hourly" | "daily";

export interface BackupRetention {
  scheduled: number;
  manual: number;
  pre_restore: number;
}

export interface BackupSchedule {
  interval: BackupInterval;
  retention: BackupRetention;
}

export interface BackupRecord {
  id: string;
  createdAt: string;
  reason: string;
  scope: "board" | "space";
  spaceId: string;
  size: number;
  protected: boolean;
  awaitingRestore: boolean;
  status: "ok" | "failed";
  error: string;
  mirrorWarning: string;
  filename: string;
  mirrored: boolean;
}

export interface BackupListPayload {
  backups: BackupRecord[];
  schedule: BackupSchedule;
  lastFailure: { at: string; error: string } | null;
  mirror: { configured: boolean; warning: string };
  hookKeyReady: boolean;
  hookKeyNotice: string;
}

interface CatalogRow {
  id: string;
  file_name: string;
  scope: string;
  space_id: string;
  reason: string;
  status: string;
  byte_size: number | string;
  protected: boolean | string | number;
  awaiting_restore?: boolean | string | number;
  created_at: string | Date;
  error: string;
}

const DEFAULT_SCHEDULE: BackupSchedule = {
  interval: "daily",
  retention: { scheduled: 14, manual: 14, pre_restore: 7 },
};

const INTERVAL_MS: Record<Exclude<BackupInterval, "off">, number> = {
  hourly: 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
};

const MIRROR_TIMEOUT_MS = BACKUP_MIRROR_TIMEOUT_MS;

export function isProtectedReason(reason: string): boolean {
  return (PROTECTED_BACKUP_REASONS as readonly string[]).includes(reason);
}

export function backupIdFromFilename(filename: string): string {
  return filename.replace(/\.json$/i, "");
}

function parseKeep(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
    throw new Error("Retention must be an integer from 1 to 3650.");
  }
  return parsed;
}

function asIso(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : String(value);
}

function asBool(value: boolean | string | number | undefined): boolean {
  return value === true || value === "t" || value === "true" || value === 1 || value === "1";
}

async function pathExists(path: string, timeoutMs = MIRROR_TIMEOUT_MS): Promise<boolean> {
  try {
    await withBackupTimeout(stat(path), timeoutMs);
    return true;
  } catch (err) {
    if (err instanceof Error && err.message === "timeout") throw err;
    return false;
  }
}

export interface BackupMirrorIo {
  list(dir: string): Promise<string[]>;
  read(path: string): Promise<Buffer>;
  write(dir: string, filename: string, header: BackupHeader): Promise<void>;
  exists(path: string): Promise<boolean>;
}

/** Hook point for restore webhooks. PR 7 wires restore.completed per Space. */
export interface BackupRestoreHooks {
  beginRestore?(): Promise<void> | void;
  endRestore?(spaceIds: string[]): Promise<void> | void;
}

export const DEFAULT_RESTORE_SPACE_ID = "spc_default";

export class RestoreConflictError extends Error {
  readonly status = 409;
  readonly code = "restore_conflict";
  constructor() {
    super("This restore was already confirmed.");
    this.name = "RestoreConflictError";
  }
}

export function backupToolFailure(err: unknown, fallbackCode: "restore_failed" | "backup_failed" | "import_failed"): McpToolResult {
  if (err instanceof RestoreConflictError) {
    return {
      text: err.message,
      isError: true,
      rpcError: { code: -32009, message: err.message, data: { code: err.code } },
    };
  }
  if (err instanceof BackupError) {
    return {
      text: err.message,
      isError: true,
      rpcError: { code: -32602, message: err.message, data: { code: err.code } },
    };
  }
  console.error("[open-mcp] Backup tool failed:", err);
  return {
    text: fallbackCode,
    isError: true,
    rpcError: { code: -32000, message: fallbackCode, data: { code: fallbackCode } },
  };
}

export async function restoredSpaceIds(db: DbClient): Promise<string[]> {
  try {
    const spaces = await db.query<{ id: string }>("select id from spaces order by id");
    const ids = spaces.rows.map((row) => row.id).filter(Boolean);
    if (ids.length) return ids;
  } catch {
    // Spaces land in PR 2. Until then the board is one Space.
  }
  try {
    const rows = await db.query<{ space_id: string }>(
      "select distinct space_id from board_notes where coalesce(space_id, '') <> '' order by space_id",
    );
    const ids = rows.rows.map((row) => row.space_id).filter(Boolean);
    if (ids.length) return ids;
  } catch {
    // board_notes may not have space_id yet.
  }
  return [DEFAULT_RESTORE_SPACE_ID];
}

export class BackupManager {
  private running = false;
  private chain: Promise<unknown> = Promise.resolve();
  private heldIds = new Set<string>();
  private consumedRestores = new Set<string>();
  private mirrorUnavailable = false;

  constructor(
    private readonly options: {
      db: DbClient;
      stateDir: string;
      backupDir: string;
      hookKey?: string;
      mirrorDir?: string;
      mirrorTimeoutMs?: number;
      mirrorIo?: BackupMirrorIo;
      restoreHooks?: BackupRestoreHooks;
    },
  ) {}

  private mirrorTimeout(): number {
    return this.options.mirrorTimeoutMs ?? MIRROR_TIMEOUT_MS;
  }

  private async listMirrorFiles(): Promise<{ files: string[]; unavailable: boolean }> {
    const mirrorDir = this.mirrorDir();
    if (!mirrorDir) return { files: [], unavailable: false };
    try {
      if (this.options.mirrorIo) {
        const files = await withBackupTimeout(this.options.mirrorIo.list(mirrorDir), this.mirrorTimeout());
        return { files, unavailable: false };
      }
      const info = await withBackupTimeout(stat(mirrorDir), this.mirrorTimeout());
      if (!info.isDirectory()) return { files: [], unavailable: true };
      const files = await listBackupFilesAsync(mirrorDir, this.mirrorTimeout());
      return { files, unavailable: false };
    } catch {
      return { files: [], unavailable: true };
    }
  }

  private async readBackupHeader(path: string, fromMirror: boolean): Promise<BackupHeader> {
    if (!fromMirror) return readBackupFile(path);
    if (this.options.mirrorIo) {
      const bytes = await withBackupTimeout(this.options.mirrorIo.read(path), this.mirrorTimeout());
      return parseBackupBytes(bytes);
    }
    return readBackupFileAsync(path, this.mirrorTimeout());
  }

  private async writeMirrorCopy(filename: string, header: BackupHeader): Promise<void> {
    const mirrorDir = this.mirrorDir();
    if (!mirrorDir) return;
    if (this.options.mirrorIo) {
      await withBackupTimeout(this.options.mirrorIo.write(mirrorDir, filename, header), this.mirrorTimeout());
      return;
    }
    await writeMirrorBackup(mirrorDir, filename, header, this.mirrorTimeout());
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  private hookKeyReady(): boolean {
    try {
      usableHookKey(this.options.hookKey);
      return true;
    } catch {
      return false;
    }
  }

  private mirrorDir(): string {
    return this.options.mirrorDir?.trim() || "";
  }

  private mirrorQueuePath(): string {
    return join(this.options.stateDir, "backup-mirror-queue.json");
  }

  private readMirrorQueue(): string[] {
    const path = this.mirrorQueuePath();
    if (!existsSync(path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { files?: string[] };
      return Array.isArray(parsed.files) ? parsed.files : [];
    } catch {
      return [];
    }
  }

  private writeMirrorQueue(files: string[]): void {
    durableWriteJson(this.mirrorQueuePath(), { files, at: new Date().toISOString() });
  }

  async retryMirrorCopies(): Promise<void> {
    const mirrorDir = this.mirrorDir();
    if (!mirrorDir) return;
    const pending = this.readMirrorQueue();
    const left: string[] = [];
    for (const filename of pending) {
      try {
        const source = resolveBackupPath(this.options.backupDir, filename);
        if (!existsSync(source)) continue;
        const header = parseBackupBytes(await readFile(source));
        await this.writeMirrorCopy(filename, header);
      } catch {
        left.push(filename);
      }
    }
    this.writeMirrorQueue(left);
  }

  async readSchedule(): Promise<BackupSchedule> {
    const schedule: BackupSchedule = {
      interval: DEFAULT_SCHEDULE.interval,
      retention: { ...DEFAULT_SCHEDULE.retention },
    };
    try {
      const res = await this.options.db.query<{ key: string; value: string }>(
        "select key, value from board_settings",
      );
      for (const row of res.rows) {
        if (row.key === "backup_interval" && (row.value === "off" || row.value === "hourly" || row.value === "daily")) {
          schedule.interval = row.value;
        }
        if (row.key === "backup_retention") {
          try {
            const parsed = JSON.parse(row.value) as Partial<BackupRetention>;
            if (parsed.scheduled !== undefined) schedule.retention.scheduled = parseKeep(parsed.scheduled);
            if (parsed.manual !== undefined) schedule.retention.manual = parseKeep(parsed.manual);
            if (parsed.pre_restore !== undefined) schedule.retention.pre_restore = parseKeep(parsed.pre_restore);
          } catch {
            // Keep defaults when the stored JSON is unreadable.
          }
        }
      }
    } catch {
      // Settings table may not exist yet.
    }
    return schedule;
  }

  async updateSchedule(patch: Partial<BackupSchedule> & { retention?: Partial<BackupRetention>; confirmRetention?: boolean }): Promise<BackupSchedule> {
    const current = await this.readSchedule();
    const next: BackupSchedule = {
      interval: patch.interval ?? current.interval,
      retention: {
        scheduled: patch.retention?.scheduled !== undefined ? parseKeep(patch.retention.scheduled) : current.retention.scheduled,
        manual: patch.retention?.manual !== undefined ? parseKeep(patch.retention.manual) : current.retention.manual,
        pre_restore: patch.retention?.pre_restore !== undefined ? parseKeep(patch.retention.pre_restore) : current.retention.pre_restore,
      },
    };
    if (next.interval !== "off" && next.interval !== "hourly" && next.interval !== "daily") {
      throw new Error("Backup interval must be off, hourly, or daily.");
    }
    const retentionChanged =
      next.retention.scheduled !== current.retention.scheduled
      || next.retention.manual !== current.retention.manual
      || next.retention.pre_restore !== current.retention.pre_restore;
    const retentionReduced =
      next.retention.scheduled < current.retention.scheduled
      || next.retention.manual < current.retention.manual
      || next.retention.pre_restore < current.retention.pre_restore;
    if (retentionReduced && !patch.confirmRetention) {
      throw new Error("Confirm before reducing backup retention.");
    }
    const rows: [string, string][] = [
      ["backup_interval", next.interval],
      ["backup_retention", JSON.stringify(next.retention)],
      ["backup_mirror_dir", this.mirrorDir()],
    ];
    for (const [key, value] of rows) {
      await this.options.db.query(
        `insert into board_settings (key, value, updated_at) values ($1, $2, now())
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, value],
      );
    }
    if (retentionChanged) await this.applyRetention();
    return next;
  }

  private async rowToRecord(row: CatalogRow): Promise<BackupRecord> {
    const filename = row.file_name;
    const mirror = await this.mirrorState(filename, row.status);
    return {
      id: row.id,
      createdAt: asIso(row.created_at),
      reason: row.reason,
      scope: row.scope === "space" ? "space" : "board",
      spaceId: row.space_id,
      size: Number(row.byte_size) || 0,
      protected: asBool(row.protected) || isProtectedReason(row.reason),
      awaitingRestore: asBool(row.awaiting_restore),
      status: row.status === "failed" ? "failed" : "ok",
      error: row.error ?? "",
      mirrorWarning: mirror.warning,
      filename,
      mirrored: mirror.mirrored,
    };
  }

  private async mirrorState(filename: string, status: string): Promise<{ warning: string; mirrored: boolean }> {
    const mirrorDir = this.mirrorDir();
    if (!mirrorDir || status === "failed" || !filename) return { warning: "", mirrored: false };
    try {
      const mirrored = this.options.mirrorIo
        ? await withBackupTimeout(this.options.mirrorIo.exists(resolveBackupPath(mirrorDir, filename)), this.mirrorTimeout())
        : await pathExists(resolveBackupPath(mirrorDir, filename), this.mirrorTimeout());
      return mirrored
        ? { warning: "", mirrored: true }
        : { warning: "Backup mirror copy is missing.", mirrored: false };
    } catch {
      return { warning: "Backup mirror timed out.", mirrored: false };
    }
  }

  private async upsertCatalog(record: {
    id: string;
    filename: string;
    scope: "board" | "space";
    spaceId: string;
    reason: string;
    status: "ok" | "failed";
    size: number;
    createdAt: string;
    error: string;
    awaitingRestore?: boolean;
    setAwaitingRestore?: boolean;
  }): Promise<void> {
    const setAwaiting = record.setAwaitingRestore === true;
    await this.options.db.query(
      `insert into backup_catalog
        (id, file_name, scope, space_id, reason, status, byte_size, protected, awaiting_restore, awaiting_restore_at, created_at, error)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (id) do update set
         file_name = excluded.file_name,
         scope = excluded.scope,
         space_id = excluded.space_id,
         reason = excluded.reason,
         status = excluded.status,
         byte_size = excluded.byte_size,
         protected = excluded.protected,
         awaiting_restore = case when $13 then excluded.awaiting_restore else backup_catalog.awaiting_restore end,
         awaiting_restore_at = case when $13 then excluded.awaiting_restore_at else backup_catalog.awaiting_restore_at end,
         created_at = excluded.created_at,
         error = excluded.error`,
      [
        record.id,
        record.filename,
        record.scope,
        record.spaceId,
        record.reason,
        record.status,
        record.size,
        isProtectedReason(record.reason),
        Boolean(record.awaitingRestore),
        record.awaitingRestore ? new Date().toISOString() : null,
        record.createdAt,
        record.error,
        setAwaiting,
      ],
    );
  }

  private async expireAbandonedRestores(): Promise<void> {
    const cutoff = new Date(Date.now() - AWAITING_RESTORE_TTL_MS).toISOString();
    await this.options.db.query(
      `update backup_catalog
          set awaiting_restore = false,
              awaiting_restore_at = null
        where awaiting_restore = true
          and coalesce(awaiting_restore_at, created_at) < $1`,
      [cutoff],
    );
  }

  private async markAwaitingRestore(id: string, awaiting: boolean): Promise<void> {
    if (awaiting) {
      await this.options.db.query(
        "update backup_catalog set awaiting_restore = true, awaiting_restore_at = now() where id = $1",
        [id],
      );
      return;
    }
    await this.options.db.query(
      "update backup_catalog set awaiting_restore = false, awaiting_restore_at = null where id = $1",
      [id],
    );
  }

  private async existingCatalog(id: string): Promise<CatalogRow | undefined> {
    const rows = await this.options.db.query<CatalogRow>("select * from backup_catalog where id = $1", [id]);
    return rows.rows[0];
  }

  private async syncFromDisk(): Promise<void> {
    mkdirSync(this.options.backupDir, { recursive: true });
    await this.retryMirrorCopies();
    await this.expireAbandonedRestores();
    const live = new Set<string>();
    const localFiles = listBackupFiles(this.options.backupDir);
    const mirrored = await this.listMirrorFiles();
    this.mirrorUnavailable = mirrored.unavailable;
    let unavailable = mirrored.unavailable;
    const files: Array<{ path: string; fromMirror: boolean }> = [
      ...localFiles.map((path) => ({ path, fromMirror: false })),
      ...mirrored.files.map((path) => ({ path, fromMirror: true })),
    ];
    for (const file of files) {
      const dir = file.fromMirror ? this.mirrorDir() : this.options.backupDir;
      try {
        const header = await this.readBackupHeader(file.path, file.fromMirror);
        const filename = basename(file.path);
        resolveBackupPath(dir, filename);
        const id = backupIdFromFilename(filename);
        live.add(id);
        const existing = await this.existingCatalog(id);
        const size = file.fromMirror
          ? Number((await withBackupTimeout(stat(file.path), this.mirrorTimeout())).size)
          : statSync(file.path).size;
        await this.upsertCatalog({
          id,
          filename,
          scope: header.scope === "space" ? "space" : (existing?.scope === "space" ? "space" : "board"),
          spaceId: header.space_id || existing?.space_id || "",
          reason: header.reason,
          status: "ok",
          size,
          createdAt: header.created_at,
          error: "",
        });
      } catch (err) {
        if (file.fromMirror) unavailable = true;
        else {
          const filename = basename(file.path);
          try {
            resolveBackupPath(dir, filename);
            live.add(backupIdFromFilename(filename));
          } catch {
            // Skip unsafe names.
          }
        }
      }
    }
    this.mirrorUnavailable = unavailable;
    if (unavailable) return;
    const rows = await this.options.db.query<CatalogRow>("select * from backup_catalog");
    for (const row of rows.rows) {
      if (row.status === "failed") continue;
      if (!live.has(row.id)) {
        await this.options.db.query("delete from backup_catalog where id = $1", [row.id]);
      }
    }
  }

  async list(): Promise<BackupListPayload> {
    return this.withLock(() => this.listUnlocked());
  }

  private async listUnlocked(): Promise<BackupListPayload> {
    await this.syncFromDisk();
    await this.options.db.query(
      `delete from backup_catalog
        where status = 'failed'
          and created_at < coalesce((select max(created_at) from backup_catalog where status = 'ok'), created_at)`,
    );
    const rows = await this.options.db.query<CatalogRow>(
      "select * from backup_catalog order by created_at desc",
    );
    const backups = [];
    for (const row of rows.rows) backups.push(await this.rowToRecord(row));
    const latestOk = backups.find((row) => row.status === "ok");
    const failed = backups.find((row) => row.status === "failed");
    const showFailure = Boolean(failed && (!latestOk || failed.createdAt > latestOk.createdAt));
    const schedule = await this.readSchedule();
    const mirrorWarning = this.mirrorUnavailable
      ? "Backup mirror unavailable."
      : (backups.find((row) => row.mirrorWarning)?.mirrorWarning || "");
    return {
      backups,
      schedule,
      lastFailure: showFailure && failed ? { at: failed.createdAt, error: failed.error } : null,
      mirror: {
        configured: Boolean(this.mirrorDir()),
        warning: mirrorWarning,
      },
      hookKeyReady: this.hookKeyReady(),
      hookKeyNotice: "Store OPEN_MCP_HOOK_KEY separately from the backups, for example in a password manager.",
    };
  }

  private async recordFailure(reason: string, error: string): Promise<BackupRecord> {
    const createdAt = new Date().toISOString();
    const id = `failed-${createdAt.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
    await this.upsertCatalog({
      id,
      filename: "",
      scope: "board",
      spaceId: "",
      reason,
      status: "failed",
      size: 0,
      createdAt,
      error,
    });
    await this.options.db.query(
      `insert into board_settings (key, value, updated_at) values ('backup_last_scheduled_attempt', $1, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [createdAt],
    );
    return {
      id,
      createdAt,
      reason,
      scope: "board",
      spaceId: "",
      size: 0,
      protected: isProtectedReason(reason),
      awaitingRestore: false,
      status: "failed",
      error,
      mirrorWarning: "",
      filename: "",
      mirrored: false,
    };
  }

  private async clearFailures(): Promise<void> {
    await this.options.db.query("delete from backup_catalog where status = 'failed'");
  }

  async create(reason: BackupReason = "manual", scope: "board" | "space" = "board", spaceId = ""): Promise<BackupRecord> {
    return this.withLock(async () => {
      try {
        const written = await writeBackupDetailed({
          db: this.options.db,
          stateDir: this.options.stateDir,
          backupDir: this.options.backupDir,
          hookKey: usableHookKey(this.options.hookKey),
          reason,
          mirrorDir: this.mirrorDir() || undefined,
          scope,
          spaceId,
        });
        if (written.mirrorError) {
          this.writeMirrorQueue([...new Set([...this.readMirrorQueue(), written.filename])]);
        }
        const header = readBackupFile(written.path);
        await this.upsertCatalog({
          id: backupIdFromFilename(written.filename),
          filename: written.filename,
          scope,
          spaceId,
          reason,
          status: "ok",
          size: statSync(written.path).size,
          createdAt: header.created_at,
          error: "",
        });
        await this.clearFailures();
        await this.applyRetentionUnlocked();
        const listed = await this.listUnlocked();
        const record = listed.backups.find((row) => row.id === backupIdFromFilename(written.filename));
        if (!record) throw new Error("Backup was written but is missing from the catalog.");
        if (written.mirrorError) {
          record.mirrorWarning = `Backup mirror failed: ${written.mirrorError}`;
        }
        return record;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.recordFailure(reason, message);
        throw err;
      }
    });
  }

  async find(id: string): Promise<BackupRecord | undefined> {
    return this.withLock(() => this.findUnlocked(id));
  }

  private async findUnlocked(id: string): Promise<BackupRecord | undefined> {
    await this.syncFromDisk();
    const row = await this.existingCatalog(id);
    return row ? this.rowToRecord(row) : undefined;
  }

  async filePath(id: string): Promise<string> {
    return this.withLock(() => this.filePathUnlocked(id));
  }

  private async filePathUnlocked(id: string): Promise<string> {
    const record = await this.findUnlocked(id);
    if (!record || record.status !== "ok" || !record.filename) {
      throw new BackupError("backup_not_found", "Backup not found");
    }
    const local = resolveBackupPath(this.options.backupDir, record.filename);
    if (existsSync(local)) return local;
    const mirrorDir = this.mirrorDir();
    if (mirrorDir) {
      const mirrored = resolveBackupPath(mirrorDir, record.filename);
      try {
        const header = await this.readBackupHeader(mirrored, true);
        mkdirSync(this.options.backupDir, { recursive: true });
        durableWriteJson(local, header);
        return local;
      } catch (err) {
        if (err instanceof Error && err.message === "timeout") {
          throw new BackupError("backup_mirror_timeout", "Backup mirror timed out.");
        }
      }
    }
    throw new BackupError("backup_not_found", "Backup not found");
  }

  async preview(id: string): Promise<Omit<RestorePreview, "revoked"> & { backupId: string }> {
    return this.withLock(() => this.previewUnlocked(id));
  }

  private async previewUnlocked(id: string): Promise<Omit<RestorePreview, "revoked"> & { backupId: string }> {
    const preview = await previewRestore({
      db: this.options.db,
      stateDir: this.options.stateDir,
      backupPath: await this.filePathUnlocked(id),
      hookKey: usableHookKey(this.options.hookKey),
      mirrorDir: this.mirrorDir() || undefined,
    });
    return { ...publicRestorePreview(preview), backupId: id };
  }

  async restore(id: string, options: {
    dryRun?: boolean;
    confirm?: boolean;
    keepKeysInactive?: boolean;
    revokeAllRestoredKeys?: boolean;
  } = {}): Promise<{ preview: Omit<RestorePreview, "revoked"> & { backupId: string }; restored: boolean }> {
    return this.withLock(async () => {
      const preview = await this.previewUnlocked(id);
      if (options.dryRun) {
        this.heldIds.add(id);
        this.consumedRestores.delete(id);
        await this.markAwaitingRestore(id, true);
        return { preview, restored: false };
      }
      if (options.confirm !== true) {
        throw new BackupError("restore_confirm_required", "Restore requires confirm=true.");
      }
      if (this.consumedRestores.has(id)) {
        throw new RestoreConflictError();
      }
      if (!preview.schemaCompatible) {
        throw schemaRestoreError(preview.restoreBlocked);
      }
      if (preview.inactiveKeys && !options.keepKeysInactive && !options.revokeAllRestoredKeys) {
        throw new BackupError("restore_keys_confirm_required", "Disaster restore needs keepKeysInactive or revokeAllRestoredKeys");
      }
      this.heldIds.add(id);
      await this.options.restoreHooks?.beginRestore?.();
      let restoredSpaces: string[] = [];
      try {
        await restoreBackup({
          db: this.options.db,
          stateDir: this.options.stateDir,
          backupPath: await this.filePathUnlocked(id),
          backupDir: this.options.backupDir,
          hookKey: usableHookKey(this.options.hookKey),
          mirrorDir: this.mirrorDir() || undefined,
          keepKeysInactive: options.keepKeysInactive,
          revokeAllRestoredKeys: options.revokeAllRestoredKeys,
          live: true,
        });
        restoredSpaces = await restoredSpaceIds(this.options.db);
        this.consumedRestores.add(id);
      } finally {
        await this.options.restoreHooks?.endRestore?.(restoredSpaces);
        this.heldIds.delete(id);
        await this.markAwaitingRestore(id, false).catch(() => undefined);
      }
      await this.listUnlocked();
      await this.applyRetentionUnlocked(id);
      return { preview, restored: true };
    });
  }

  async cancelPreview(id: string): Promise<void> {
    return this.withLock(async () => {
      this.heldIds.delete(id);
      await this.markAwaitingRestore(id, false);
    });
  }

  async delete(id: string, confirmProtected = false): Promise<void> {
    return this.withLock(() => this.deleteUnlocked(id, confirmProtected));
  }

  private async deleteUnlocked(id: string, confirmProtected = false): Promise<void> {
    const record = await this.findUnlocked(id);
    if (!record) throw new BackupError("backup_not_found", "Backup not found");
    if (record.protected && !confirmProtected) {
      throw new Error(`Delete protected backup from ${record.createdAt}? Restore will no longer be able to use this file.`);
    }
    if (record.filename) {
      const path = resolveBackupPath(this.options.backupDir, record.filename);
      try {
        await unlink(path);
      } catch {
        // Local file may already be gone.
      }
      const mirrorDir = this.mirrorDir();
      if (mirrorDir) {
        try {
          const mirrored = resolveBackupPath(mirrorDir, record.filename);
          if (this.options.mirrorIo) {
            await withBackupTimeout(this.options.mirrorIo.exists(mirrored), this.mirrorTimeout());
          }
          await withBackupTimeout(unlink(mirrored), this.mirrorTimeout());
        } catch {
          // Local delete still succeeds if the mirror copy cannot be removed.
        }
      }
    }
    await this.options.db.query("delete from backup_catalog where id = $1", [id]);
  }

  async upload(bytes: Buffer): Promise<{ backup: BackupRecord; preview: Omit<RestorePreview, "revoked"> & { backupId: string; previewId: string } }> {
    return this.withLock(async () => {
      if (bytes.length > BACKUP_UPLOAD_MAX_BYTES) {
        throw new Error(`Backup upload exceeds the ${BACKUP_UPLOAD_MAX_BYTES} byte limit.`);
      }
      const header = parseBackupBytes(bytes);
      decryptBackup(header, usableHookKey(this.options.hookKey));
      const filename = backupFilename(header.created_at, header.reason);
      mkdirSync(this.options.backupDir, { recursive: true });
      const dest = resolveBackupPath(this.options.backupDir, filename);
      const tempName = `upload-${Date.now()}-${randomBytes(3).toString("hex")}.tmp`;
      const tempPath = resolveBackupTempPath(this.options.backupDir, tempName);
      writeFileSync(tempPath, bytes, { mode: 0o600 });
      try {
        chmodSync(tempPath, 0o600);
      } catch {
        // Windows may ignore POSIX modes.
      }
      let wroteDest = false;
      try {
        const hookKey = usableHookKey(this.options.hookKey);
        if (existsSync(dest)) {
          const existingHeader = readBackupFile(dest);
          if (canonicalBackupContent(existingHeader, hookKey) !== canonicalBackupContent(header, hookKey)) {
            throw new Error("A different backup already uses this filename.");
          }
        } else {
          durableWriteJson(dest, header);
          wroteDest = true;
        }
        const preview = await previewRestore({
          db: this.options.db,
          stateDir: this.options.stateDir,
          backupPath: dest,
          hookKey,
          mirrorDir: this.mirrorDir() || undefined,
        });
        const id = backupIdFromFilename(filename);
        await this.upsertCatalog({
          id,
          filename,
          scope: header.scope === "space" ? "space" : "board",
          spaceId: header.space_id || "",
          reason: header.reason,
          status: "ok",
          size: statSync(dest).size,
          createdAt: header.created_at,
          error: "",
          awaitingRestore: true,
          setAwaitingRestore: true,
        });
        this.heldIds.add(id);
        const listed = await this.listUnlocked();
        const backup = listed.backups.find((row) => row.id === id);
        if (!backup) throw new Error("Uploaded backup could not be stored.");
        return { backup, preview: { ...publicRestorePreview(preview), backupId: id, previewId: id } };
      } catch (err) {
        if (wroteDest && existsSync(dest)) {
          try {
            unlinkSync(dest);
          } catch {
            // Keep the original error if cleanup fails.
          }
        }
        throw err;
      } finally {
        if (existsSync(tempPath)) {
          unlinkSync(tempPath);
        }
      }
    });
  }

  async applyRetention(): Promise<string[]> {
    return this.withLock(() => this.applyRetentionUnlocked());
  }

  private async applyRetentionUnlocked(keepId?: string): Promise<string[]> {
    const schedule = await this.readSchedule();
    await this.syncFromDisk();
    await this.options.db.query("delete from backup_catalog where status = 'failed' and created_at < now() - interval '7 days'");
    const rows = await this.options.db.query<CatalogRow>("select * from backup_catalog");
    const removed: string[] = [];
    const keepByReason: Record<string, number | "protected"> = {
      scheduled: schedule.retention.scheduled,
      manual: schedule.retention.manual,
      pre_restore: schedule.retention.pre_restore,
      pre_reset: "protected",
      pre_delete: "protected",
      pre_migration: "protected",
    };
    const groups = new Map<string, CatalogRow[]>();
    for (const row of rows.rows) {
      if (row.status !== "ok") continue;
      if (asBool(row.awaiting_restore) || this.heldIds.has(row.id) || row.id === keepId) continue;
      const key = `${row.scope}\0${row.space_id}\0${row.reason}`;
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    for (const [key, group] of groups) {
      const reason = key.split("\0")[2] ?? "";
      const keep = keepByReason[reason];
      if (keep === "protected" || keep === undefined) continue;
      const ordered = [...group].sort((a, b) => asIso(b.created_at).localeCompare(asIso(a.created_at)));
      for (const extra of ordered.slice(keep)) {
        await this.deleteUnlocked(extra.id, true);
        removed.push(extra.id);
      }
    }
    return removed;
  }

  private async lastScheduledAttempt(): Promise<number> {
    try {
      const res = await this.options.db.query<{ value: string }>(
        "select value from board_settings where key = 'backup_last_scheduled_attempt'",
      );
      const parsed = Date.parse(res.rows[0]?.value ?? "");
      return Number.isFinite(parsed) ? parsed : 0;
    } catch {
      return 0;
    }
  }

  async runScheduledIfDue(now = Date.now()): Promise<BackupRecord | null> {
    if (this.running) return null;
    const schedule = await this.readSchedule();
    if (schedule.interval === "off") return null;
    const dueAfter = INTERVAL_MS[schedule.interval];
    const lastAttempt = await this.lastScheduledAttempt();
    if (lastAttempt && now - lastAttempt < dueAfter) return null;
    const listed = await this.list();
    const last = listed.backups.find((row) => row.reason === "scheduled" && row.status === "ok");
    if (!lastAttempt && last && now - Date.parse(last.createdAt) < dueAfter) return null;
    this.running = true;
    try {
      await this.options.db.query(
        `insert into board_settings (key, value, updated_at) values ('backup_last_scheduled_attempt', $1, now())
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [new Date(now).toISOString()],
      );
      return await this.create("scheduled");
    } catch {
      return null;
    } finally {
      this.running = false;
    }
  }
}

export function createBackupToolModule(manager: BackupManager): McpToolModule {
  return {
    name: "backups",
    version: "0.1.0",
    description: "Admin-only encrypted Board backups.",
    tools: [
      {
        name: "list_backups",
        description: "List encrypted Board backups. Admin token only.",
        inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
        async handler(_args: Record<string, unknown>, ctx: { identity: { kind: string } }) {
          requireAdminToken(ctx);
          try {
            const listed = await manager.list();
            return { text: JSON.stringify(listed, null, 2) };
          } catch (err) {
            return backupToolFailure(err, "backup_failed");
          }
        },
      },
      {
        name: "create_backup",
        description: "Create an encrypted Board backup. Admin token only.",
        inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
        async handler(_args: Record<string, unknown>, ctx: { identity: { kind: string } }) {
          requireAdminToken(ctx);
          try {
            const backup = await manager.create("manual");
            return { text: JSON.stringify(backup, null, 2), target: backup.id };
          } catch (err) {
            return backupToolFailure(err, "backup_failed");
          }
        },
      },
      {
        name: "restore_backup",
        description: "Restore an encrypted Board backup. Destructive. Admin token only. Pass dry_run to preview. Live restore refuses older schemas; use CLI rollback for those files.",
        inputSchema: {
          type: "object" as const,
          properties: {
            id: { type: "string" },
            dry_run: { type: "boolean" },
            confirm: { type: "boolean" },
            keep_keys_inactive: { type: "boolean" },
            revoke_all_restored_keys: { type: "boolean" },
          },
          required: ["id"],
          additionalProperties: false,
        },
        async handler(args: Record<string, unknown>, ctx: { identity: { kind: string } }) {
          requireAdminToken(ctx);
          try {
            const id = String(args.id ?? "").trim();
            if (!id) throw new BackupError("backup_id_required", "id is required");
            const result = await manager.restore(id, {
              dryRun: Boolean(args.dry_run),
              confirm: args.confirm === true,
              keepKeysInactive: Boolean(args.keep_keys_inactive),
              revokeAllRestoredKeys: Boolean(args.revoke_all_restored_keys),
            });
            return { text: JSON.stringify(result, null, 2), target: id };
          } catch (err) {
            return backupToolFailure(err, "restore_failed");
          }
        },
      },
      {
        name: "delete_backup",
        description: "Delete an encrypted Board backup. Admin token only. Protected backups require confirm=true.",
        inputSchema: {
          type: "object" as const,
          properties: {
            id: { type: "string" },
            confirm: { type: "boolean" },
          },
          required: ["id"],
          additionalProperties: false,
        },
        async handler(args: Record<string, unknown>, ctx: { identity: { kind: string } }) {
          requireAdminToken(ctx);
          try {
            const id = String(args.id ?? "").trim();
            if (!id) throw new BackupError("backup_id_required", "id is required");
            await manager.delete(id, args.confirm === true);
            return { text: `Deleted backup ${id}.`, target: id };
          } catch (err) {
            return backupToolFailure(err, "backup_failed");
          }
        },
      },
    ],
  };
}

function requireAdminToken(ctx: { identity: { kind: string } }): void {
  if (ctx.identity.kind !== "admin") {
    throw new Error("This action requires admin.");
  }
}
