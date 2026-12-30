import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  backupFilename,
  listBackupFiles,
  previewRestore,
  readBackupFile,
  restoreBackup,
  writeBackupDetailed,
  type RestorePreview,
} from "./backup.js";
import type { DbClient } from "./db.js";
import { durableWriteJson, usableHookKey } from "./denylist.js";
import type { McpToolModule } from "./types.js";

export const BACKUP_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
export const PROTECTED_BACKUP_REASONS = ["pre_reset", "pre_delete", "pre_migration"] as const;
export const BACKUP_REASONS = [
  "scheduled",
  "manual",
  "pre_reset",
  "pre_delete",
  "pre_migration",
  "pre_restore",
] as const;

export type BackupReason = (typeof BACKUP_REASONS)[number];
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
  status: "ok" | "failed";
  error: string;
  mirrorWarning: string;
  filename: string;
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

export function isProtectedReason(reason: string): boolean {
  return (PROTECTED_BACKUP_REASONS as readonly string[]).includes(reason);
}

export function backupIdFromFilename(filename: string): string {
  return filename.replace(/\.json$/i, "");
}

function clampKeep(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(3650, Math.max(1, Math.floor(parsed)));
}

function asIso(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : String(value);
}

function asBool(value: boolean | string | number): boolean {
  return value === true || value === "t" || value === "true" || value === 1 || value === "1";
}

export class BackupManager {
  private running = false;

  constructor(
    private readonly options: {
      db: DbClient;
      stateDir: string;
      backupDir: string;
      hookKey?: string;
      mirrorDir?: string;
    },
  ) {}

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
            schedule.retention.scheduled = clampKeep(parsed.scheduled, 14);
            schedule.retention.manual = clampKeep(parsed.manual, 14);
            schedule.retention.pre_restore = clampKeep(parsed.pre_restore, 7);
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

  async updateSchedule(patch: Partial<BackupSchedule> & { retention?: Partial<BackupRetention> }): Promise<BackupSchedule> {
    const current = await this.readSchedule();
    const next: BackupSchedule = {
      interval: patch.interval ?? current.interval,
      retention: {
        scheduled: clampKeep(patch.retention?.scheduled ?? current.retention.scheduled, current.retention.scheduled),
        manual: clampKeep(patch.retention?.manual ?? current.retention.manual, current.retention.manual),
        pre_restore: clampKeep(patch.retention?.pre_restore ?? current.retention.pre_restore, current.retention.pre_restore),
      },
    };
    if (next.interval !== "off" && next.interval !== "hourly" && next.interval !== "daily") {
      throw new Error("Backup interval must be off, hourly, or daily.");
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
    await this.applyRetention();
    return next;
  }

  private rowToRecord(row: CatalogRow): BackupRecord {
    const filename = row.file_name;
    return {
      id: row.id,
      createdAt: asIso(row.created_at),
      reason: row.reason,
      scope: row.scope === "space" ? "space" : "board",
      spaceId: row.space_id,
      size: Number(row.byte_size) || 0,
      protected: asBool(row.protected) || isProtectedReason(row.reason),
      status: row.status === "failed" ? "failed" : "ok",
      error: row.error ?? "",
      mirrorWarning: this.mirrorWarningFor(filename, row.status),
      filename,
    };
  }

  private mirrorWarningFor(filename: string, status: string): string {
    const mirrorDir = this.mirrorDir();
    if (!mirrorDir || status === "failed" || !filename) return "";
    if (existsSync(join(mirrorDir, filename))) return "";
    return "Backup mirror copy is missing.";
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
  }): Promise<void> {
    await this.options.db.query(
      `insert into backup_catalog
        (id, file_name, scope, space_id, reason, status, byte_size, protected, created_at, error)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (id) do update set
         file_name = excluded.file_name,
         scope = excluded.scope,
         space_id = excluded.space_id,
         reason = excluded.reason,
         status = excluded.status,
         byte_size = excluded.byte_size,
         protected = excluded.protected,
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
        record.createdAt,
        record.error,
      ],
    );
  }

  private async syncFromDisk(): Promise<void> {
    mkdirSync(this.options.backupDir, { recursive: true });
    const live = new Set<string>();
    for (const path of listBackupFiles(this.options.backupDir)) {
      try {
        const header = readBackupFile(path);
        const filename = basename(path);
        const id = backupIdFromFilename(filename);
        live.add(id);
        await this.upsertCatalog({
          id,
          filename,
          scope: "board",
          spaceId: "",
          reason: header.reason,
          status: "ok",
          size: statSync(path).size,
          createdAt: header.created_at,
          error: "",
        });
      } catch {
        // Skip files that are not backups.
      }
    }
    const rows = await this.options.db.query<CatalogRow>("select * from backup_catalog");
    for (const row of rows.rows) {
      if (row.status === "failed") continue;
      if (!live.has(row.id)) {
        await this.options.db.query("delete from backup_catalog where id = $1", [row.id]);
      }
    }
  }

  async list(): Promise<BackupListPayload> {
    await this.syncFromDisk();
    const rows = await this.options.db.query<CatalogRow>(
      "select * from backup_catalog order by created_at desc",
    );
    const backups = rows.rows.map((row) => this.rowToRecord(row));
    const failed = backups.find((row) => row.status === "failed");
    const schedule = await this.readSchedule();
    const mirrorWarning = backups.find((row) => row.mirrorWarning)?.mirrorWarning || "";
    return {
      backups,
      schedule,
      lastFailure: failed ? { at: failed.createdAt, error: failed.error } : null,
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
    return {
      id,
      createdAt,
      reason,
      scope: "board",
      spaceId: "",
      size: 0,
      protected: isProtectedReason(reason),
      status: "failed",
      error,
      mirrorWarning: "",
      filename: "",
    };
  }

  async create(reason: BackupReason = "manual", scope: "board" | "space" = "board", spaceId = ""): Promise<BackupRecord> {
    try {
      const written = await writeBackupDetailed({
        db: this.options.db,
        stateDir: this.options.stateDir,
        backupDir: this.options.backupDir,
        hookKey: usableHookKey(this.options.hookKey),
        reason,
        mirrorDir: this.mirrorDir() || undefined,
      });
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
      await this.applyRetention();
      const listed = await this.list();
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
  }

  async find(id: string): Promise<BackupRecord | undefined> {
    await this.syncFromDisk();
    const rows = await this.options.db.query<CatalogRow>("select * from backup_catalog where id = $1", [id]);
    return rows.rows[0] ? this.rowToRecord(rows.rows[0]) : undefined;
  }

  async filePath(id: string): Promise<string> {
    const record = await this.find(id);
    if (!record || record.status !== "ok" || !record.filename) {
      throw new Error("Backup not found");
    }
    const path = join(this.options.backupDir, record.filename);
    if (!existsSync(path)) throw new Error("Backup not found");
    return path;
  }

  async preview(id: string): Promise<RestorePreview & { backupId: string }> {
    const preview = await previewRestore({
      db: this.options.db,
      stateDir: this.options.stateDir,
      backupPath: await this.filePath(id),
      hookKey: usableHookKey(this.options.hookKey),
      mirrorDir: this.mirrorDir() || undefined,
    });
    return { ...preview, backupId: id };
  }

  async restore(id: string, options: {
    dryRun?: boolean;
    keepKeysInactive?: boolean;
    revokeAllRestoredKeys?: boolean;
  } = {}): Promise<{ preview: RestorePreview & { backupId: string }; restored: boolean }> {
    const preview = await this.preview(id);
    if (options.dryRun) return { preview, restored: false };
    if (preview.inactiveKeys && !options.keepKeysInactive && !options.revokeAllRestoredKeys) {
      throw new Error("Disaster restore needs keepKeysInactive or revokeAllRestoredKeys");
    }
    await restoreBackup({
      db: this.options.db,
      stateDir: this.options.stateDir,
      backupPath: await this.filePath(id),
      backupDir: this.options.backupDir,
      hookKey: usableHookKey(this.options.hookKey),
      mirrorDir: this.mirrorDir() || undefined,
      keepKeysInactive: options.keepKeysInactive,
      revokeAllRestoredKeys: options.revokeAllRestoredKeys,
    });
    await this.list();
    await this.applyRetention();
    return { preview, restored: true };
  }

  async delete(id: string, confirmProtected = false): Promise<void> {
    const record = await this.find(id);
    if (!record) throw new Error("Backup not found");
    if (record.protected && !confirmProtected) {
      throw new Error(`Delete protected backup from ${record.createdAt}? Restore will no longer be able to use this file.`);
    }
    if (record.filename) {
      const path = join(this.options.backupDir, record.filename);
      if (existsSync(path)) unlinkSync(path);
      const mirrorDir = this.mirrorDir();
      if (mirrorDir) {
        const mirrored = join(mirrorDir, record.filename);
        if (existsSync(mirrored)) {
          try {
            unlinkSync(mirrored);
          } catch {
            // Local delete still succeeds if the mirror copy cannot be removed.
          }
        }
      }
    }
    await this.options.db.query("delete from backup_catalog where id = $1", [id]);
  }

  async upload(bytes: Buffer): Promise<{ backup: BackupRecord; preview: RestorePreview & { backupId: string; previewId: string } }> {
    if (bytes.length > BACKUP_UPLOAD_MAX_BYTES) {
      throw new Error(`Backup upload exceeds the ${BACKUP_UPLOAD_MAX_BYTES} byte limit.`);
    }
    try {
      JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error("Uploaded file is not valid JSON.");
    }
    mkdirSync(this.options.backupDir, { recursive: true });
    const tempName = `upload-${Date.now()}-${randomBytes(3).toString("hex")}.json`;
    const tempPath = join(this.options.backupDir, tempName);
    writeFileSync(tempPath, bytes);
    try {
      const header = readBackupFile(tempPath);
      const filename = backupFilename(header.created_at, header.reason || "manual");
      const dest = join(this.options.backupDir, filename);
      const createdHere = !existsSync(dest);
      if (createdHere) durableWriteJson(dest, header);
      unlinkSync(tempPath);
      try {
        await previewRestore({
          db: this.options.db,
          stateDir: this.options.stateDir,
          backupPath: dest,
          hookKey: usableHookKey(this.options.hookKey),
          mirrorDir: this.mirrorDir() || undefined,
        });
      } catch (err) {
        if (createdHere && existsSync(dest)) unlinkSync(dest);
        throw err;
      }
      const listed = await this.list();
      const backup = listed.backups.find((row) => row.filename === filename);
      if (!backup) throw new Error("Uploaded backup could not be stored.");
      const preview = await this.preview(backup.id);
      return { backup, preview: { ...preview, previewId: backup.id } };
    } catch (err) {
      if (existsSync(tempPath)) unlinkSync(tempPath);
      throw err;
    }
  }

  async applyRetention(): Promise<string[]> {
    const schedule = await this.readSchedule();
    await this.syncFromDisk();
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
        await this.delete(extra.id, true);
        removed.push(extra.id);
      }
    }
    return removed;
  }

  async runScheduledIfDue(now = Date.now()): Promise<BackupRecord | null> {
    if (this.running) return null;
    const schedule = await this.readSchedule();
    if (schedule.interval === "off") return null;
    const listed = await this.list();
    const last = listed.backups.find((row) => row.reason === "scheduled" && row.status === "ok");
    const dueAfter = INTERVAL_MS[schedule.interval];
    if (last && now - Date.parse(last.createdAt) < dueAfter) return null;
    this.running = true;
    try {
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
          const listed = await manager.list();
          return { text: JSON.stringify(listed, null, 2) };
        },
      },
      {
        name: "create_backup",
        description: "Create an encrypted Board backup. Admin token only.",
        inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
        async handler(_args: Record<string, unknown>, ctx: { identity: { kind: string } }) {
          requireAdminToken(ctx);
          const backup = await manager.create("manual");
          return { text: JSON.stringify(backup, null, 2), target: backup.id };
        },
      },
      {
        name: "restore_backup",
        description: "Restore an encrypted Board backup. Destructive. Admin token only. Pass dry_run to preview.",
        inputSchema: {
          type: "object" as const,
          properties: {
            id: { type: "string" },
            dry_run: { type: "boolean" },
            keep_keys_inactive: { type: "boolean" },
            revoke_all_restored_keys: { type: "boolean" },
          },
          required: ["id"],
          additionalProperties: false,
        },
        async handler(args: Record<string, unknown>, ctx: { identity: { kind: string } }) {
          requireAdminToken(ctx);
          const id = String(args.id ?? "").trim();
          if (!id) throw new Error("id is required");
          const result = await manager.restore(id, {
            dryRun: Boolean(args.dry_run),
            keepKeysInactive: Boolean(args.keep_keys_inactive),
            revokeAllRestoredKeys: Boolean(args.revoke_all_restored_keys),
          });
          return { text: JSON.stringify(result, null, 2), target: id };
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
          const id = String(args.id ?? "").trim();
          if (!id) throw new Error("id is required");
          await manager.delete(id, Boolean(args.confirm));
          return { text: `Deleted backup ${id}.`, target: id };
        },
      },
    ],
  };
}

function requireAdminToken(ctx: { identity: { kind: string } }): void {
  if (ctx.identity.kind !== "admin_token") {
    throw new Error("This action requires admin.");
  }
}
