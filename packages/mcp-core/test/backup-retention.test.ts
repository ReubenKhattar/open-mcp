import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AWAITING_RESTORE_TTL_MS,
  BackupManager,
  CORE_MIGRATIONS,
  createBackupToolModule,
  createDbClient,
  prepareDatabase,
  readBackupFile,
  type BackupMirrorIo,
  type DbClient,
} from "../src/index.js";

const HOOK = "unit-test-secret-encryption-key-2026";

async function openManager(mirrorDir?: string, extra?: {
  mirrorTimeoutMs?: number;
  mirrorIo?: BackupMirrorIo;
}): Promise<{
  db: DbClient;
  manager: BackupManager;
  stateDir: string;
  backupDir: string;
}> {
  const stateDir = mkdtempSync(join(tmpdir(), "omcp-ret-"));
  const backupDir = join(stateDir, "backups");
  const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
  await prepareDatabase({
    db,
    migrations: CORE_MIGRATIONS,
    stateDir,
    backupDir,
    hookKey: HOOK,
  });
  await db.exec(`
    create table if not exists board_settings (
      key text primary key,
      value text not null,
      updated_at timestamptz not null default now()
    );
  `);
  const manager = new BackupManager({
    db,
    stateDir,
    backupDir,
    hookKey: HOOK,
    mirrorDir,
    mirrorTimeoutMs: extra?.mirrorTimeoutMs,
    mirrorIo: extra?.mirrorIo,
  });
  return { db, manager, stateDir, backupDir };
}

function hangingMirrorIo(): BackupMirrorIo {
  const hang = () => new Promise<never>(() => undefined);
  return {
    list: hang,
    read: hang,
    write: hang,
    exists: hang,
  };
}

async function pause(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("backup scheduler and retention", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  it("creates a scheduled backup when the daily interval is due", async () => {
    const { db, manager } = await openManager();
    opened.push(db);
    const created = await manager.runScheduledIfDue();
    expect(created?.reason).toBe("scheduled");
    const listed = await manager.list();
    expect(listed.backups.some((row) => row.reason === "scheduled" && row.status === "ok")).toBe(true);
    expect(await manager.runScheduledIfDue()).toBeNull();
  });

  it("keeps the newest scheduled and manual backups and never prunes protected backups", async () => {
    const { db, manager } = await openManager();
    opened.push(db);
    await manager.updateSchedule({
      interval: "off",
      retention: { scheduled: 2, manual: 2, pre_restore: 1 },
      confirmRetention: true,
    });
    for (let i = 0; i < 3; i++) {
      await manager.create("manual");
      await pause();
    }
    for (let i = 0; i < 3; i++) {
      await manager.create("scheduled");
      await pause();
    }
    await manager.create("pre_restore");
    await pause();
    await manager.create("pre_restore");
    await pause();
    const protectedReset = await manager.create("pre_reset");
    await pause();
    await manager.create("pre_reset");
    await pause();
    const protectedMigration = await manager.create("pre_migration");
    await manager.applyRetention();
    const listed = await manager.list();
    const ok = listed.backups.filter((row) => row.status === "ok");
    expect(ok.filter((row) => row.reason === "manual")).toHaveLength(2);
    expect(ok.filter((row) => row.reason === "scheduled")).toHaveLength(2);
    expect(ok.filter((row) => row.reason === "pre_restore")).toHaveLength(1);
    expect(ok.filter((row) => row.reason === "pre_reset").length).toBeGreaterThanOrEqual(2);
    expect(ok.some((row) => row.id === protectedReset.id)).toBe(true);
    expect(ok.some((row) => row.id === protectedMigration.id)).toBe(true);
    await expect(manager.delete(protectedReset.id, false)).rejects.toThrow("Delete protected backup");
    expect((await manager.find(protectedReset.id))?.id).toBe(protectedReset.id);
  });

  it("does not prune when only the backup interval changes", async () => {
    const { db, manager } = await openManager();
    opened.push(db);
    await manager.updateSchedule({
      interval: "off",
      retention: { scheduled: 2, manual: 2, pre_restore: 1 },
      confirmRetention: true,
    });
    await manager.create("manual");
    await pause();
    await manager.create("manual");
    await manager.updateSchedule({ interval: "hourly" });
    const listed = await manager.list();
    expect(listed.backups.filter((row) => row.reason === "manual" && row.status === "ok")).toHaveLength(2);
  });

  it("retries a failed mirror copy after the mirror becomes writable", async () => {
    const blocked = join(mkdtempSync(join(tmpdir(), "omcp-mirror-retry-")), "not-a-dir");
    writeFileSync(blocked, "nope");
    const { db, manager, stateDir } = await openManager(blocked);
    opened.push(db);
    const created = await manager.create("manual");
    expect(created.mirrorWarning.length).toBeGreaterThan(0);
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-ready-"));
    const retry = new BackupManager({
      db,
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
      mirrorDir,
    });
    await retry.retryMirrorCopies();
    const listed = await retry.list();
    expect(listed.backups.find((row) => row.id === created.id)?.mirrored).toBe(true);
    expect(listed.backups.find((row) => row.id === created.id)?.mirrorWarning).toBe("");
  });

  it("lists a mirror-only backup and clears failure rows after a later success", async () => {
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-only-"));
    const { db, manager, backupDir, stateDir } = await openManager(mirrorDir);
    opened.push(db);
    const created = await manager.create("manual");
    const local = join(backupDir, created.filename);
    const mirrored = join(mirrorDir, created.filename);
    const { copyFileSync, unlinkSync } = await import("node:fs");
    copyFileSync(local, mirrored);
    unlinkSync(local);
    const listed = await manager.list();
    expect(listed.backups.some((row) => row.id === created.id && row.mirrored)).toBe(true);
    expect(await manager.filePath(created.id)).toContain(created.filename);

    await expect(manager.create("manual")).resolves.toBeTruthy();
    await db.query("update mcp_keys set label = label");
    const failing = new BackupManager({
      db,
      stateDir,
      backupDir,
      hookKey: "open-mcp-local-dev-hook-encryption-key",
      mirrorDir,
    });
    await expect(failing.create("manual")).rejects.toThrow("OPEN_MCP_HOOK_KEY");
    const failedList = await failing.list();
    expect(failedList.lastFailure).toBeTruthy();
    await manager.create("manual");
    const recovered = await manager.list();
    expect(recovered.lastFailure).toBeNull();
    expect(recovered.backups.some((row) => row.status === "failed")).toBe(false);
  });

  it("keeps the local backup and records a mirror warning when the mirror write fails", async () => {
    const blocked = join(mkdtempSync(join(tmpdir(), "omcp-mirror-block-")), "not-a-dir");
    writeFileSync(blocked, "nope");
    const { db, manager } = await openManager(blocked);
    opened.push(db);
    const created = await manager.create("manual");
    expect(created.status).toBe("ok");
    expect(created.filename).toBeTruthy();
    const listed = await manager.list();
    expect(listed.mirror.configured).toBe(true);
    expect(listed.mirror.warning.length).toBeGreaterThan(0);
    expect(listed.backups.some((row) => row.id === created.id && row.status === "ok")).toBe(true);
  });

  it("lists backups without blocking the event loop when the mirror never responds", async () => {
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-hang-"));
    const { db, manager } = await openManager(mirrorDir, { mirrorTimeoutMs: 80, mirrorIo: hangingMirrorIo() });
    opened.push(db);
    let ticked = false;
    const started = Date.now();
    const listing = manager.list();
    await new Promise((resolve) => setTimeout(resolve, 20));
    ticked = true;
    const listed = await listing;
    expect(ticked).toBe(true);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(listed.backups).toEqual([]);
  });

  it("keeps awaiting_restore across a concurrent list", async () => {
    const { db, manager, backupDir } = await openManager();
    opened.push(db);
    const created = await manager.create("manual");
    const bytes = await import("node:fs").then((fs) => fs.readFileSync(join(backupDir, created.filename)));
    const uploaded = await manager.upload(bytes);
    const [listed] = await Promise.all([manager.list(), manager.list()]);
    expect(listed.backups.find((row) => row.id === uploaded.backup.id)?.awaitingRestore).toBe(true);
    expect((await manager.find(uploaded.backup.id))?.awaitingRestore).toBe(true);
  });

  it("keeps mirror-only catalog rows when the mirror listing times out", async () => {
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-keep-"));
    const first = await openManager(mirrorDir);
    opened.push(first.db);
    const created = await first.manager.create("manual");
    const { copyFileSync, unlinkSync } = await import("node:fs");
    copyFileSync(join(first.backupDir, created.filename), join(mirrorDir, created.filename));
    unlinkSync(join(first.backupDir, created.filename));
    expect((await first.manager.list()).backups.some((row) => row.id === created.id)).toBe(true);
    const hung = new BackupManager({
      db: first.db,
      stateDir: first.stateDir,
      backupDir: first.backupDir,
      hookKey: HOOK,
      mirrorDir,
      mirrorTimeoutMs: 80,
      mirrorIo: hangingMirrorIo(),
    });
    const listed = await hung.list();
    expect(listed.backups.some((row) => row.id === created.id)).toBe(true);
    expect(listed.mirror.warning).toBe("Backup mirror unavailable.");
  });

  it("keeps mirror-only catalog rows when the mirror folder is missing or unreadable", async () => {
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-gone-"));
    const { db, manager, backupDir } = await openManager(mirrorDir);
    opened.push(db);
    const created = await manager.create("manual");
    const { copyFileSync, unlinkSync, rmSync, writeFileSync } = await import("node:fs");
    copyFileSync(join(backupDir, created.filename), join(mirrorDir, created.filename));
    unlinkSync(join(backupDir, created.filename));
    expect((await manager.list()).backups.some((row) => row.id === created.id)).toBe(true);
    rmSync(mirrorDir, { recursive: true, force: true });
    const missing = await manager.list();
    expect(missing.backups.some((row) => row.id === created.id)).toBe(true);
    expect(missing.mirror.warning).toBe("Backup mirror unavailable.");
    writeFileSync(mirrorDir, "not-a-dir");
    const blocked = await manager.list();
    expect(blocked.backups.some((row) => row.id === created.id)).toBe(true);
    expect(blocked.mirror.warning).toBe("Backup mirror unavailable.");
  });

  it("ignores upload temp files and deletes them when preview fails", async () => {
    const { db, manager, backupDir } = await openManager();
    opened.push(db);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(join(backupDir, "leftover.tmp"), "not-a-backup");
    const listed = await manager.list();
    expect(listed.backups.some((row) => row.filename.endsWith(".tmp"))).toBe(false);
    const created = await manager.create("manual");
    const bytes = await import("node:fs").then((fs) => fs.readFileSync(join(backupDir, created.filename)));
    const { unlinkSync } = await import("node:fs");
    unlinkSync(join(backupDir, created.filename));
    mkdirSync(join(backupDir, created.filename));
    await expect(manager.upload(bytes)).rejects.toThrow();
    expect(readdirSync(backupDir).some((name) => name.startsWith("upload-") && name.endsWith(".tmp"))).toBe(false);
  });

  it("accepts a re-upload of the original download after the stored copy was rewritten", async () => {
    const { db, manager, backupDir } = await openManager();
    opened.push(db);
    const created = await manager.create("manual");
    const original = await import("node:fs").then((fs) => fs.readFileSync(join(backupDir, created.filename)));
    const rewritten = Buffer.from(`${JSON.stringify(JSON.parse(original.toString("utf8")))}\n`);
    expect(rewritten.equals(original)).toBe(false);
    writeFileSync(join(backupDir, created.filename), rewritten);
    const uploaded = await manager.upload(original);
    expect(uploaded.backup.id).toBe(created.id);
    expect(readBackupFile(join(backupDir, created.filename)).created_at).toBeTruthy();
  });

  it("expires an abandoned awaiting_restore after 24 hours", async () => {
    const { db, manager } = await openManager();
    opened.push(db);
    const created = await manager.create("manual");
    await manager.preview(created.id);
    await db.query(
      "update backup_catalog set awaiting_restore = true, awaiting_restore_at = $2 where id = $1",
      [created.id, new Date(Date.now() - AWAITING_RESTORE_TTL_MS - 1000).toISOString()],
    );
    const listed = await manager.list();
    expect(listed.backups.find((row) => row.id === created.id)?.awaitingRestore).toBe(false);
  });

  it("protects an uploaded backup from retention pruning until restore is confirmed", async () => {
    const { db, manager, backupDir } = await openManager();
    opened.push(db);
    await manager.updateSchedule({
      interval: "off",
      retention: { scheduled: 14, manual: 14, pre_restore: 7 },
      confirmRetention: true,
    });
    const older = await manager.create("manual");
    await pause();
    await manager.create("manual");
    const bytes = await import("node:fs").then((fs) => fs.readFileSync(join(backupDir, older.filename)));
    const uploaded = await manager.upload(bytes);
    await manager.updateSchedule({
      retention: { scheduled: 1, manual: 1, pre_restore: 1 },
      confirmRetention: true,
    });
    await manager.applyRetention();
    expect((await manager.find(uploaded.backup.id))?.id).toBe(uploaded.backup.id);
  });

  it("rejects restore confirm values other than boolean true", async () => {
    const { db, manager } = await openManager();
    opened.push(db);
    const created = await manager.create("manual");
    const tools = createBackupToolModule(manager);
    const restore = tools.tools.find((tool) => tool.name === "restore_backup");
    expect(restore).toBeTruthy();
    const ctx = { identity: { kind: "admin" as const, id: "admin", label: "admin" } };
    for (const confirm of ["false", "true", 1, undefined]) {
      const result = await restore!.handler({ id: created.id, confirm }, ctx);
      expect(result.isError).toBe(true);
      expect(result.rpcError?.data).toEqual({ code: "restore_confirm_required" });
      expect(result.text).toContain("confirm=true");
    }
    await expect(manager.restore(created.id, { confirm: "false" as unknown as boolean })).rejects.toThrow("confirm=true");
  });

  it("calls the restore hook once per restored Space and suppresses during restore", async () => {
    const { db, manager, stateDir, backupDir } = await openManager();
    opened.push(db);
    await db.exec(`
      create table if not exists spaces (
        id text primary key,
        name text not null,
        slug text not null
      );
    `);
    await db.query("insert into spaces (id, name, slug) values ('spc_default', 'Default', 'default'), ('spc_alpha', 'Alpha', 'alpha')");
    const created = await manager.create("manual");
    const events: string[] = [];
    const hooked = new BackupManager({
      db,
      stateDir,
      backupDir,
      hookKey: HOOK,
      restoreHooks: {
        beginRestore: () => {
          events.push("begin");
        },
        endRestore: (spaceIds) => {
          events.push(`end:${spaceIds.join(",")}`);
        },
      },
    });
    await hooked.restore(created.id, { confirm: true });
    expect(events[0]).toBe("begin");
    expect(events[1]).toBe("end:spc_alpha,spc_default");
  });
});
