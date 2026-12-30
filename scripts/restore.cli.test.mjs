import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RESTORE = resolve(ROOT, "scripts/restore.mjs");
const HOOK = "unit-test-secret-encryption-key-2026";
const tempDirs = [];

function runRestore(args, env) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, ["--", RESTORE, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("exit", (code) => {
      resolveResult({ code: code ?? 1, output });
    });
  });
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/restore.mjs", () => {
  it("loads the compiled core package and restores a backup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-restore-cli-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: core.CORE_MIGRATIONS,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    const keys = new core.ApiKeyStore(db, { stateDir: dataDir, hookKey: HOOK });
    const created = await keys.createKey({ label: "cli-restore" });
    const backupPath = await core.writeBackup({
      db,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });
    await db.query("update mcp_keys set label = 'changed' where id = $1", [created.key.id]);
    await db.close();

    const result = await runRestore(["--file", backupPath, "--yes"], {
      OPEN_MCP_HOOK_KEY: HOOK,
      PGLITE_DATA_DIR: dataDir,
      DATABASE_URL: "",
    });
    expect(result.output).toContain("Restore complete.");
    expect(result.code).toBe(0);

    const restored = await core.createDbClient({ pgliteDataDir: dataDir });
    try {
      const row = await restored.query("select label from mcp_keys where id = $1", [created.key.id]);
      expect(row.rows[0]?.label).toBe("cli-restore");
    } finally {
      await restored.close();
    }
    expect(readdirSync(join(dataDir, "backups")).some((name) => name.includes("pre_restore"))).toBe(true);
  }, 30000);

  it("does not restore when --yes is false or missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-restore-confirm-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: core.CORE_MIGRATIONS,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    const keys = new core.ApiKeyStore(db, { stateDir: dataDir, hookKey: HOOK });
    const created = await keys.createKey({ label: "cli-restore" });
    const backupPath = await core.writeBackup({
      db,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });
    await db.query("update mcp_keys set label = 'changed' where id = $1", [created.key.id]);
    await db.close();

    for (const args of [
      ["--file", backupPath],
      ["--file", backupPath, "--yes", "false"],
      ["--file", backupPath, "--yes", "true"],
      ["--file", backupPath, "--yes=false"],
      ["--file", backupPath, "--yes", "1"],
    ]) {
      const result = await runRestore(args, {
        OPEN_MCP_HOOK_KEY: HOOK,
        PGLITE_DATA_DIR: dataDir,
        DATABASE_URL: "",
      });
      expect(result.code).toBe(2);
    }

    const restored = await core.createDbClient({ pgliteDataDir: dataDir });
    try {
      const row = await restored.query("select label from mcp_keys where id = $1", [created.key.id]);
      expect(row.rows[0]?.label).toBe("changed");
    } finally {
      await restored.close();
    }
  }, 30000);

  it("rolls a PR 1 database back to the pre-Spaces schema through the CLI", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-rollback-cli-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
    const preV2 = [
      ...core.CORE_MIGRATIONS.filter((migration) => migration.id < "core_0004"),
      ...notes.NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009"),
    ];

    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: preV2,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    await db.query(
      `insert into directory_members (id, name, handle, kind, role)
       values ('member-rollback', 'Alfred', 'alfred', 'bot', '')`,
    );
    await db.query(
      `insert into assignment_groups (id, name, slug, description)
       values ('group-rollback', 'Ops', 'ops', '')`,
    );
    await db.query(
      `insert into projects (id, name, slug, description)
       values ('project-rollback', 'Inbox', 'inbox', '')`,
    );
    await db.query(
      `insert into board_notes
         (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by,
          caller_id, assigned_to_id, watch_list, group_id)
       values ('note-rollback', 'Keep PR1 row', 'Body', 'Inbox', 'Notes', '', '', 'task', 'Ops',
               'open', 'normal', '', 'member-rollback', 'member-rollback', '["member-rollback"]', 'group-rollback')`,
    );
    const before = await schemaFingerprint(db);
    await db.close();

    const upgraded = await core.createDbClient({ pgliteDataDir: dataDir });
    const prepared = await core.prepareDatabase({
      db: upgraded,
      migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    expect(prepared.backupPath).toBeTruthy();
    await upgraded.query(
      `insert into board_notes (id, title, body, project, folder, source, tags, kind, status, priority, space_id)
       values ('note-after-upgrade', 'Post upgrade', '', 'Inbox', 'Notes', '', '', 'task', 'open', 'normal', 'spc_default')`,
    );
    await upgraded.close();

    const result = await runRestore(["--file", prepared.backupPath, "--yes", "--rollback-pre-v2"], {
      OPEN_MCP_HOOK_KEY: HOOK,
      PGLITE_DATA_DIR: dataDir,
      DATABASE_URL: "",
      ADMIN_PASSWORD: "rollback-admin-password",
      OPEN_MCP_INSECURE_OPEN_ADMIN: "",
    });
    expect(result.output).toContain("Restore complete.");
    expect(result.code).toBe(0);

    const restored = await core.createDbClient({ pgliteDataDir: dataDir });
    try {
      const after = await schemaFingerprint(restored);
      expect(after.tables).toEqual(before.tables);
      expect(after.tables).not.toContain("spaces");
      expect(after.tables).not.toContain("record_watchers");
      expect(after.columns).toEqual(before.columns);
      expect(after.columns.some((column) =>
        (column.column_name === "space_id" || column.column_name === "project_id")
        && column.table_name !== "backup_catalog"
        && !String(column.table_name).startsWith("admin_"),
      )).toBe(false);
      expect(after.constraints).toEqual(before.constraints);
      expect(after.constraints.some((row) => /space/i.test(row.conname) || /space/i.test(row.def))).toBe(false);
      expect(after.indexes).toEqual(before.indexes);
      const defaults = after.columns.filter((column) =>
        column.table_name === "board_notes" && ["assigned_to_id", "group_id", "caller_id"].includes(column.column_name),
      );
      expect(defaults).toEqual(expect.arrayContaining([
        expect.objectContaining({ column_name: "assigned_to_id", is_nullable: "NO", column_default: "''::text" }),
        expect.objectContaining({ column_name: "group_id", is_nullable: "NO", column_default: "''::text" }),
        expect.objectContaining({ column_name: "caller_id", is_nullable: "NO", column_default: "''::text" }),
      ]));
      const kept = await restored.query("select title from board_notes where id = 'note-rollback'");
      expect(kept.rows[0]?.title).toBe("Keep PR1 row");
      const gone = await restored.query("select id from board_notes where id = 'note-after-upgrade'");
      expect(gone.rows).toHaveLength(0);
      const migrations = await restored.query("select id from open_mcp_migrations where id >= 'notes_0009' order by id");
      expect(migrations.rows).toHaveLength(0);
    } finally {
      await restored.close();
    }
  }, 30000);

  it("keeps install_kind and open_admin_disabled after a CLI restore of a pre-notes_0006 backup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-restore-markers-cli-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
    const preQueue = [
      ...core.CORE_MIGRATIONS.filter((migration) => migration.id < "core_0004"),
      ...notes.NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0006"),
    ];

    const db = await core.createDbClient({ pgliteDataDir: dataDir });
    await core.prepareDatabase({
      db,
      migrations: preQueue,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    await db.query(
      `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
       values ('legacy-marker-cli-key', 'legacy', '', $1, 'omcp_legacy', 'active', 'test')`,
      [core.sha256Hex("omcp_legacy_marker_cli_token")],
    );
    await db.close();

    const upgraded = await core.createDbClient({ pgliteDataDir: dataDir });
    const prepared = await core.prepareDatabase({
      db: upgraded,
      migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
    });
    expect(prepared.backupPath).toBeTruthy();
    const store = new core.AdminStore(upgraded);
    await store.setSetting("install_kind", "upgrade");
    await store.setSetting("open_admin_disabled", "true");
    await upgraded.close();

    const result = await runRestore(["--file", prepared.backupPath, "--yes", "--rollback-pre-v2"], {
      OPEN_MCP_HOOK_KEY: HOOK,
      PGLITE_DATA_DIR: dataDir,
      DATABASE_URL: "",
      ADMIN_PASSWORD: "rollback-admin-password",
      OPEN_MCP_INSECURE_OPEN_ADMIN: "",
    });
    expect(result.output).toContain("Restore complete.");
    expect(result.code).toBe(0);

    const restored = await core.createDbClient({ pgliteDataDir: dataDir });
    try {
      const markers = await restored.query(
        "select key, value from board_settings where key in ('install_kind', 'open_admin_disabled') order by key",
      );
      expect(markers.rows).toEqual([
        { key: "install_kind", value: "upgrade" },
        { key: "open_admin_disabled", value: "true" },
      ]);
    } finally {
      await restored.close();
    }

    const { createOpenMcpApp } = await import(pathToFileURL(resolve(ROOT, "apps/server/src/server/app.ts")).href);
    const app = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
      hookSecret: HOOK,
    });
    try {
      const denied = await app.app.request("http://127.0.0.1:3000/api/keys");
      expect(denied.status).toBe(403);
    } finally {
      await app.close();
    }
  }, 30000);
});

async function schemaFingerprint(db) {
  const tables = await db.query(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name`,
  );
  const columns = await db.query(
    `select table_name, column_name, data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = 'public'
      order by table_name, ordinal_position`,
  );
  const constraints = await db.query(
    `select c.conrelid::regclass::text as table_name, c.conname, c.contype, pg_get_constraintdef(c.oid) as def
       from pg_constraint c
       join pg_namespace n on n.oid = c.connamespace
      where n.nspname = 'public'
      order by 1, 2`,
  );
  const indexes = await db.query(
    `select tablename, indexname, indexdef
       from pg_indexes
      where schemaname = 'public'
      order by tablename, indexname`,
  );
  return {
    tables: tables.rows.map((row) => row.table_name),
    columns: columns.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
  };
}
