import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AdminStore,
  ApiKeyStore,
  CORE_MIGRATIONS,
  createDbClient,
  decryptBackup,
  ensureDenylist,
  prepareDatabase,
  previewRestore,
  readBackupFile,
  restoreBackup,
  runMigrations,
  writeBackup,
  type DbClient,
} from "../src/index.js";

const HOOK = "unit-test-secret-encryption-key-2026";

async function openDb(): Promise<{ db: DbClient; stateDir: string; backupDir: string }> {
  const stateDir = mkdtempSync(join(tmpdir(), "omcp-bak-"));
  const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
  await prepareDatabase({
    db,
    migrations: CORE_MIGRATIONS,
    stateDir,
    backupDir: join(stateDir, "backups"),
    hookKey: HOOK,
  });
  return { db, stateDir, backupDir: join(stateDir, "backups") };
}

describe("encrypted backups", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  it("refuses a backup while the development fallback key is in use", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    await expect(writeBackup({
      db,
      stateDir,
      backupDir,
      hookKey: "open-mcp-local-dev-hook-encryption-key",
      reason: "manual",
    })).rejects.toThrow("Set OPEN_MCP_HOOK_KEY before backing up.");
  });

  it("writes an encrypted snapshot whose header has key_id and install_id", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const keys = new ApiKeyStore(db, { stateDir, hookKey: HOOK });
    await keys.createKey({ label: "build-agent" });
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain("omcp_");
    const header = readBackupFile(file);
    expect(header.key_id).toMatch(/^[0-9a-f]{8}$/);
    expect(header.install_id).toMatch(/^[0-9a-f]{32}$/);
    expect(header.ciphertext.length).toBeGreaterThan(20);
  });

  it("restores key hashes and keeps a key revoked after the backup", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const keys = new ApiKeyStore(db, { stateDir, hookKey: HOOK });
    const first = await keys.createKey({ label: "one" });
    const second = await keys.createKey({ label: "two" });
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    await keys.revokeKey(second.key.id);
    await db.query("update mcp_keys set label = 'changed' where id = $1", [first.key.id]);
    const preview = await previewRestore({ db, stateDir, backupPath: file, hookKey: HOOK });
    expect(preview.path).toBe("same-install");
    await restoreBackup({ db, stateDir, backupPath: file, hookKey: HOOK });
    const rows = await db.query<{ id: string; status: string; label: string }>("select id, status, label from mcp_keys");
    const restoredFirst = rows.rows.find((row) => row.id === first.key.id);
    const restoredSecond = rows.rows.find((row) => row.id === second.key.id);
    expect(restoredFirst?.label).toBe("one");
    expect(restoredFirst?.status).toBe("active");
    expect(restoredSecond?.status).toBe("revoked");
  });

  it("excludes admin password, sessions, and setup tables and keeps current admin rows on restore", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const store = new AdminStore(db);
    await store.saveFirstPassword({ password: "twelve-chars!" });
    const oldSession = await store.createSession({ userAgent: "BackupPhone" });
    const created = await store.createSetupCode();
    await store.consumeSetupCode(created.code);
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const snapshot = decryptBackup(readBackupFile(file), HOOK);
    expect(snapshot.tables.admin_password).toBeUndefined();
    expect(snapshot.tables.admin_sessions).toBeUndefined();
    expect(snapshot.tables.admin_setup_codes).toBeUndefined();
    expect(snapshot.tables.admin_setup_grants).toBeUndefined();

    await store.changePassword({ currentSessionId: oldSession.id, newPassword: "current-password!" });
    const current = await store.createSession({ userAgent: "CurrentPhone" });
    await restoreBackup({ db, stateDir, backupPath: file, hookKey: HOOK });
    expect(await store.verifyUiPassword("current-password!")).toBe(true);
    expect(await store.verifyUiPassword("twelve-chars!")).toBe(false);
    expect(await store.findValidSession(current.token)).toBeTruthy();
    const sessions = await store.listSessions();
    expect(sessions.some((row) => row.userAgent === "CurrentPhone")).toBe(true);
  });

  it("keeps the current install_kind and never clears open_admin_disabled on restore", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const store = new AdminStore(db);
    await store.setSetting("install_kind", "upgrade");
    await store.setSetting("open_admin_disabled", "false");
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    await store.setSetting("install_kind", "fresh");
    await store.setSetting("open_admin_disabled", "true");
    await restoreBackup({ db, stateDir, backupPath: file, hookKey: HOOK });
    expect(await store.getSetting("install_kind")).toBe("fresh");
    expect(await store.getSetting("open_admin_disabled")).toBe("true");
  });

  it("restores on the same install when the mirror is offline", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const keys = new ApiKeyStore(db, { stateDir, hookKey: HOOK });
    const created = await keys.createKey({ label: "live" });
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const preview = await previewRestore({
      db,
      stateDir,
      backupPath: file,
      hookKey: HOOK,
      mirrorDir: join(stateDir, "missing-mirror"),
    });
    expect(preview.path).toBe("same-install");
    expect(preview.warning).toContain("mirror unavailable");
    await restoreBackup({
      db,
      stateDir,
      backupPath: file,
      hookKey: HOOK,
      mirrorDir: join(stateDir, "missing-mirror"),
    });
    const row = await db.query<{ status: string }>("select status from mcp_keys where id = $1", [created.key.id]);
    expect(row.rows[0]?.status).toBe("active");
  });

  it("rolls back a failed migration and keeps the previous schema", async () => {
    const { db } = await openDb();
    opened.push(db);
    await expect(runMigrations(db, [{
      id: "core_fail_test",
      sql: "create table migration_partial (id text); select missing_column from migration_partial;",
    }])).rejects.toThrow();
    const applied = await db.query<{ id: string }>("select id from open_mcp_migrations where id = 'core_fail_test'");
    expect(applied.rows).toHaveLength(0);
    const tables = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_name = 'migration_partial'",
    );
    expect(tables.rows).toHaveLength(0);
  });

  it("treats a fresh install empty list as a disaster restore", async () => {
    const source = await openDb();
    opened.push(source.db);
    const keys = new ApiKeyStore(source.db, { stateDir: source.stateDir, hookKey: HOOK });
    await keys.createKey({ label: "one" });
    const file = await writeBackup({
      db: source.db,
      stateDir: source.stateDir,
      backupDir: source.backupDir,
      hookKey: HOOK,
      reason: "manual",
    });

    const freshDir = mkdtempSync(join(tmpdir(), "omcp-fresh-"));
    ensureDenylist(freshDir, [], true);
    const freshDb = await createDbClient({ pgliteDataDir: join(freshDir, "db") });
    opened.push(freshDb);
    await prepareDatabase({
      db: freshDb,
      migrations: CORE_MIGRATIONS,
      stateDir: freshDir,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
    });
    const preview = await previewRestore({ db: freshDb, stateDir: freshDir, backupPath: file, hookKey: HOOK });
    expect(preview.path).toBe("disaster");
    expect(preview.inactiveKeys).toBe(true);
    await restoreBackup({
      db: freshDb,
      stateDir: freshDir,
      backupPath: file,
      hookKey: HOOK,
      keepKeysInactive: true,
    });
    const rows = await freshDb.query<{ status: string }>("select status from mcp_keys");
    expect(rows.rows.every((row) => row.status === "revoked")).toBe(true);
  });

  it("rejects a backup whose header fields were edited", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const fields: Array<[string, unknown]> = [
      ["install_id", "ffffffffffffffffffffffffffffffff"],
      ["key_id", "deadbeef"],
      ["version", 2],
      ["format", "other-backup"],
      ["created_at", "1999-01-01T00:00:00.000Z"],
      ["reason", "tampered"],
    ];
    for (const [field, value] of fields) {
      const tampered = { ...original, [field]: value };
      const path = join(stateDir, `tampered-${field}.json`);
      writeFileSync(path, `${JSON.stringify(tampered)}\n`);
      await expect(previewRestore({ db, stateDir, backupPath: path, hookKey: HOOK })).rejects.toThrow();
    }
  });

  it("aborts restore when the pre-restore backup cannot be written", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const keys = new ApiKeyStore(db, { stateDir, hookKey: HOOK });
    const created = await keys.createKey({ label: "keep-me" });
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    await db.query("update mcp_keys set label = 'changed' where id = $1", [created.key.id]);
    const blocked = join(stateDir, "not-a-dir");
    writeFileSync(blocked, "nope");
    await expect(restoreBackup({
      db,
      stateDir,
      backupPath: file,
      backupDir: blocked,
      hookKey: HOOK,
    })).rejects.toThrow("Pre-restore backup failed");
    const row = await db.query<{ label: string }>("select label from mcp_keys where id = $1", [created.key.id]);
    expect(row.rows[0]?.label).toBe("changed");
  });

  it("stops before migrating when the freshness check fails", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const keys = new ApiKeyStore(db, { stateDir, hookKey: HOOK });
    await keys.createKey({ label: "keep" });
    const failing: DbClient = {
      driver: db.driver,
      query: async (sql, params) => {
        if (sql.includes("information_schema.tables")) throw new Error("freshness probe failed");
        return db.query(sql, params);
      },
      exec: (sql) => db.exec(sql),
      withTransaction: (fn) => db.withTransaction(fn),
      close: async () => undefined,
    };
    await expect(prepareDatabase({
      db: failing,
      migrations: [...CORE_MIGRATIONS, { id: "core_freshness_probe", sql: "create table freshness_probe (id text)" }],
      stateDir,
      backupDir,
      hookKey: HOOK,
    })).rejects.toThrow("freshness probe failed");
    const applied = await db.query<{ id: string }>("select id from open_mcp_migrations where id = 'core_freshness_probe'");
    expect(applied.rows).toHaveLength(0);
  });

  it("refuses to start when the denylist file is unreadable", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-bad-deny-"));
    writeFileSync(join(stateDir, "revoked-keys.json"), "{not-json");
    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    opened.push(db);
    await expect(prepareDatabase({
      db,
      migrations: CORE_MIGRATIONS,
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
    })).rejects.toThrow("unreadable");
  });
});
