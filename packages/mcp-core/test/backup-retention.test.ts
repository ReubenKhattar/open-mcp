import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BackupManager,
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  type DbClient,
} from "../src/index.js";

const HOOK = "unit-test-secret-encryption-key-2026";

async function openManager(mirrorDir?: string): Promise<{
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
  const manager = new BackupManager({ db, stateDir, backupDir, hookKey: HOOK, mirrorDir });
  return { db, manager, stateDir, backupDir };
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
});
