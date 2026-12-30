import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  restoreBackup,
  sha256Hex,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS } from "@open-mcp/tools-notes";

const HOOK = "unit-test-secret-encryption-key-2026";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("pre-v2 restore drops key-scope schema", () => {
  it("removes labels, audit log, and key-scope columns when rolling back a PR 1 backup", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-scope-restore-"));
    tempDirs.push(stateDir);
    const backupDir = join(stateDir, "backups");
    const preV2 = [
      ...CORE_MIGRATIONS.filter((migration) => migration.id < "core_0006"),
      ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009"),
    ];

    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    try {
      const prepared = await prepareDatabase({
        db,
        migrations: preV2,
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      expect(prepared.backupPath).toBeNull();
      await db.query(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
         values ('legacy-restore-key', 'legacy', '', $1, 'omcp_legacy', 'active', 'test')`,
        [sha256Hex("omcp_legacy_restore_token")],
      );

      const upgraded = await prepareDatabase({
        db,
        migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      expect(upgraded.backupPath).toBeTruthy();

      const upgradedTables = await db.query<{ table_name: string }>(
        `select table_name from information_schema.tables
          where table_schema = 'public' and table_name in ('labels', 'admin_audit_log', 'spaces')
          order by table_name`,
      );
      expect(upgradedTables.rows.map((row) => row.table_name)).toEqual([
        "admin_audit_log",
        "labels",
        "spaces",
      ]);

      await restoreBackup({
        db,
        stateDir,
        backupPath: upgraded.backupPath!,
        backupDir,
        hookKey: HOOK,
        rollbackPreV2: true,
      });

      const tables = await db.query<{ table_name: string }>(
        `select table_name from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'
          order by table_name`,
      );
      const tableNames = tables.rows.map((row) => row.table_name);
      const leftoverTables = ["labels", "admin_audit_log", "spaces"].filter((name) => tableNames.includes(name));
      expect(leftoverTables, `leftover tables after pre-v2 restore: ${tableNames.join(", ")}`).toEqual([]);

      const keyColumns = await db.query<{ column_name: string }>(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'mcp_keys'
          order by column_name`,
      );
      const columnNames = keyColumns.rows.map((row) => row.column_name);
      const leftoverColumns = ["access", "project_ids", "label_names", "restriction_mode", "space_id"].filter((name) =>
        columnNames.includes(name),
      );
      expect(leftoverColumns, `leftover mcp_keys columns after pre-v2 restore: ${columnNames.join(", ")}`).toEqual([]);

      const kept = await db.query<{ label: string }>(
        "select label from mcp_keys where id = 'legacy-restore-key'",
      );
      expect(kept.rows[0]?.label).toBe("legacy");
    } finally {
      await db.close();
    }
  });

  it("upgrades a PR 1 database, rolls it back, and upgrades again", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-scope-upgrade-rollback-"));
    tempDirs.push(stateDir);
    const backupDir = join(stateDir, "backups");
    const preV2 = [
      ...CORE_MIGRATIONS.filter((migration) => migration.id < "core_0006"),
      ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009"),
    ];
    const current = [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS];

    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    try {
      await prepareDatabase({
        db,
        migrations: preV2,
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      await db.query(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
         values ('legacy-upgrade-key', 'legacy-upgrade', '', $1, 'omcp_legacy', 'active', 'test')`,
        [sha256Hex("omcp_legacy_upgrade_token")],
      );

      const upgraded = await prepareDatabase({
        db,
        migrations: current,
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      expect(upgraded.backupPath).toBeTruthy();

      await restoreBackup({
        db,
        stateDir,
        backupPath: upgraded.backupPath!,
        backupDir,
        hookKey: HOOK,
        rollbackPreV2: true,
        migrations: current,
      });

      const rolledBack = await db.query<{ id: string }>(
        "select id from open_mcp_migrations where id in ('core_0006_key_scopes', 'notes_0011_labels')",
      );
      expect(rolledBack.rows).toEqual([]);

      const again = await prepareDatabase({
        db,
        migrations: current,
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      expect(again.backupPath).toBeTruthy();

      const tables = await db.query<{ table_name: string }>(
        `select table_name from information_schema.tables
          where table_schema = 'public' and table_name in ('labels', 'admin_audit_log')
          order by table_name`,
      );
      expect(tables.rows.map((row) => row.table_name)).toEqual(["admin_audit_log", "labels"]);

      const key = await db.query<{
        label: string;
        access: string;
        project_ids: string;
        label_names: string;
        restriction_mode: string;
      }>("select label, access, project_ids, label_names, restriction_mode from mcp_keys where id = 'legacy-upgrade-key'");
      expect(key.rows[0]).toMatchObject({
        label: "legacy-upgrade",
        access: "write",
        project_ids: "[]",
        label_names: "[]",
        restriction_mode: "open",
      });
    } finally {
      await db.close();
    }
  });

  it("rolls back when two Spaces share the same label name", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-scope-dup-labels-"));
    tempDirs.push(stateDir);
    const backupDir = join(stateDir, "backups");
    const preV2 = [
      ...CORE_MIGRATIONS.filter((migration) => migration.id < "core_0006"),
      ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009"),
    ];

    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    try {
      await prepareDatabase({
        db,
        migrations: preV2,
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      await db.query(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
         values ('legacy-dup-label-key', 'legacy-dup', '', $1, 'omcp_legacy', 'active', 'test')`,
        [sha256Hex("omcp_legacy_dup_label_token")],
      );

      const upgraded = await prepareDatabase({
        db,
        migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
        stateDir,
        backupDir,
        hookKey: HOOK,
      });
      expect(upgraded.backupPath).toBeTruthy();

      await db.query(
        `insert into spaces (id, name, slug, version)
         values ('spc_work', 'Work', 'work', 1)`,
      );
      await db.query(
        `insert into labels (id, space_id, name, version)
         values ('lbl-default-priority', 'spc_default', 'priority', 1),
                ('lbl-work-priority', 'spc_work', 'priority', 1)`,
      );
      const shared = await db.query<{ space_id: string }>(
        "select space_id from labels where name = 'priority' order by space_id",
      );
      expect(shared.rows.map((row) => row.space_id)).toEqual(["spc_default", "spc_work"]);

      await restoreBackup({
        db,
        stateDir,
        backupPath: upgraded.backupPath!,
        backupDir,
        hookKey: HOOK,
        rollbackPreV2: true,
      });

      const tables = await db.query<{ table_name: string }>(
        `select table_name from information_schema.tables
          where table_schema = 'public' and table_name in ('labels', 'admin_audit_log', 'spaces')`,
      );
      expect(tables.rows).toEqual([]);
      const kept = await db.query<{ label: string }>(
        "select label from mcp_keys where id = 'legacy-dup-label-key'",
      );
      expect(kept.rows[0]?.label).toBe("legacy-dup");
    } finally {
      await db.close();
    }
  });
});
