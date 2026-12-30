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
  encryptBackup,
  previewRestore,
  readBackupFile,
  restoreBackup,
  restorePreservedAdminMarkers,
  runMigrations,
  writeBackup,
  BACKUP_SKIP_TABLES,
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
    expect(header.scope).toBe("board");
    expect(header.space_id).toBe("");
  });

  it("rejects backup paths with Windows separators or ADS colons", async () => {
    const { resolveBackupPath } = await import("../src/index.js");
    expect(() => resolveBackupPath("/tmp/backups", "..\\escape.json")).toThrow("unsafe");
    expect(() => resolveBackupPath("/tmp/backups", "backup.json:ads")).toThrow("unsafe");
    expect(() => resolveBackupPath("/tmp/backups", "nested/backup.json")).toThrow("unsafe");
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

  it("recreates board_settings and keeps install markers when restoring a pre-notes_0006 backup", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const store = new AdminStore(db);
    await store.setSetting("install_kind", "upgrade");
    await store.setSetting("open_admin_disabled", "true");
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const snapshot = decryptBackup(readBackupFile(file), HOOK);
    delete snapshot.tables.board_settings;
    snapshot.tables.open_mcp_migrations = (snapshot.tables.open_mcp_migrations ?? []).filter((row) => {
      const id = String(row.id ?? "");
      return id !== "notes_0006_reliable_queue" && !id.startsWith("core_0004") && !id.startsWith("core_0005");
    });
    const oldPath = join(backupDir, "pre-notes-0006.json");
    writeFileSync(oldPath, JSON.stringify(encryptBackup(snapshot, HOOK, "manual")));
    await db.query("drop table if exists board_settings");
    await restorePreservedAdminMarkers(db, { installKind: "upgrade", openAdminWasDisabled: true });
    expect(await store.getSetting("install_kind")).toBe("upgrade");
    expect(await store.getSetting("open_admin_disabled")).toBe("true");
    await restoreBackup({ db, stateDir, backupPath: oldPath, hookKey: HOOK, rollbackPreV2: true });
    expect(await store.getSetting("install_kind")).toBe("upgrade");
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

  it("refuses live restore when the backup has an unknown migration", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const header = readBackupFile(file);
    const snapshot = decryptBackup(header, HOOK);
    snapshot.tables.open_mcp_migrations = [
      ...(snapshot.tables.open_mcp_migrations ?? []),
      { id: "core_9999_future" },
    ];
    const future = encryptBackup(snapshot, HOOK, "manual");
    const futurePath = join(backupDir, "future-migration.json");
    writeFileSync(futurePath, `${JSON.stringify(future)}\n`);
    const preview = await previewRestore({ db, stateDir, backupPath: futurePath, hookKey: HOOK });
    expect(preview.schemaCompatible).toBe(false);
    expect(preview.restoreBlocked).toMatch(/does not know|unknown|newer/i);
    await expect(restoreBackup({
      db,
      stateDir,
      backupPath: futurePath,
      backupDir,
      hookKey: HOOK,
      live: true,
    })).rejects.toThrow(/does not know|unknown|newer/i);
    const applied = await db.query<{ id: string }>("select id from open_mcp_migrations where id = 'core_9999_future'");
    expect(applied.rows).toHaveLength(0);
  });

  it("refuses live restore when the backup has an unknown table", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const header = readBackupFile(file);
    const snapshot = decryptBackup(header, HOOK);
    snapshot.tables.future_table = [{ id: "x" }];
    const future = encryptBackup(snapshot, HOOK, "manual");
    const futurePath = join(backupDir, "future-table.json");
    writeFileSync(futurePath, `${JSON.stringify(future)}\n`);
    const preview = await previewRestore({ db, stateDir, backupPath: futurePath, hookKey: HOOK });
    expect(preview.schemaCompatible).toBe(false);
    expect(preview.restoreBlocked).toMatch(/does not know|unknown|newer/i);
    await expect(restoreBackup({
      db,
      stateDir,
      backupPath: futurePath,
      backupDir,
      hookKey: HOOK,
      live: true,
    })).rejects.toThrow(/does not know|unknown|newer/i);
  });

  it("skips admin tables in snapshots, schema checks, and restore", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    expect([...BACKUP_SKIP_TABLES]).toEqual([
      "admin_password",
      "admin_sessions",
      "admin_setup_codes",
      "admin_setup_grants",
    ]);
    await db.query("insert into admin_password (id, password_hash) values ('1', 'live-hash')");
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const snapshot = decryptBackup(readBackupFile(file), HOOK);
    expect(snapshot.tables.admin_password).toBeUndefined();
    expect(snapshot.tables.admin_sessions).toBeUndefined();
    await db.query("update admin_password set password_hash = 'changed' where id = '1'");
    const preview = await previewRestore({ db, stateDir, backupPath: file, hookKey: HOOK });
    expect(preview.schemaCompatible).toBe(true);
    await restoreBackup({ db, stateDir, backupPath: file, backupDir, hookKey: HOOK, live: true });
    const row = await db.query<{ password_hash: string }>("select password_hash from admin_password where id = '1'");
    expect(row.rows[0]?.password_hash).toBe("changed");
  });

  it("rejects malformed snapshots during preview with a clean error", async () => {
    const { db, stateDir, backupDir } = await openDb();
    opened.push(db);
    const file = await writeBackup({ db, stateDir, backupDir, hookKey: HOOK, reason: "manual" });
    const snapshot = decryptBackup(readBackupFile(file), HOOK);
    const fixtures: Array<{ name: string; mutate: (value: typeof snapshot) => unknown; match: RegExp }> = [
      {
        name: "tables-array",
        mutate: (value) => ({ ...value, tables: [] }),
        match: /malformed/i,
      },
      {
        name: "row-string",
        mutate: (value) => ({ ...value, tables: { ...value.tables, mcp_keys: ["bad-row"] } }),
        match: /malformed row/i,
      },
      {
        name: "row-null",
        mutate: (value) => ({ ...value, tables: { ...value.tables, board_settings: [null] } }),
        match: /malformed row/i,
      },
      {
        name: "denylist-entries",
        mutate: (value) => ({ ...value, denylist: { ...value.denylist, entries: "nope" } }),
        match: /denylist entries/i,
      },
    ];
    for (const fixture of fixtures) {
      const header = encryptBackup(fixture.mutate(snapshot) as typeof snapshot, HOOK, "manual");
      const path = join(backupDir, `${fixture.name}.json`);
      writeFileSync(path, `${JSON.stringify(header)}\n`);
      await expect(previewRestore({ db, stateDir, backupPath: path, hookKey: HOOK })).rejects.toThrow(fixture.match);
      await expect(restoreBackup({
        db,
        stateDir,
        backupPath: path,
        backupDir,
        hookKey: HOOK,
        live: true,
      })).rejects.toThrow(fixture.match);
    }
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
