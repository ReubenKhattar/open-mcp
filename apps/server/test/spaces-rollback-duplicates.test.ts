import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  restoreBackup,
  writeBackup,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS } from "@open-mcp/tools-notes";

const HOOK = "unit-test-secret-encryption-key-2026";

describe("CLI rollback with duplicate slugs across Spaces", () => {
  it("rolls back after another Space reused a project slug, group slug, and member handle", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-rollback-dup-"));
    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    await prepareDatabase({
      db,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009")],
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
    });
    await db.query(`insert into directory_members (id, name, handle, kind, role) values ('m-pre', 'Pre', 'shared', 'bot', '')`);
    await db.query(`insert into assignment_groups (id, name, slug, description) values ('g-pre', 'Ops', 'ops', '')`);
    await db.query(`insert into projects (id, name, slug, description) values ('p-pre', 'Inbox', 'inbox', '')`);
    const file = await writeBackup({ db, stateDir, backupDir: join(stateDir, "backups"), hookKey: HOOK, reason: "manual" });
    await db.close();

    const currentDir = mkdtempSync(join(tmpdir(), "omcp-rollback-dup-current-"));
    const current = await createDbClient({ pgliteDataDir: join(currentDir, "db") });
    await prepareDatabase({
      db: current,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir: currentDir,
      backupDir: join(currentDir, "backups"),
      hookKey: HOOK,
    });
    await current.query(`insert into spaces (id, name, slug, version) values ('spc_work', 'Work', 'work', 1)`);
    await current.query(`insert into directory_members (id, name, handle, kind, role, space_id) values ('m-work', 'Work', 'shared', 'bot', '', 'spc_work')`);
    await current.query(`insert into assignment_groups (id, name, slug, description, space_id) values ('g-work', 'Ops', 'ops', '', 'spc_work')`);
    await current.query(`insert into projects (id, name, slug, description, space_id) values ('p-work', 'Inbox', 'inbox', '', 'spc_work')`);
    await restoreBackup({
      db: current,
      stateDir: currentDir,
      backupPath: file,
      backupDir: join(currentDir, "backups"),
      hookKey: HOOK,
      keepKeysInactive: true,
      rollbackPreV2: true,
    });
    const members = await current.query<{ handle: string }>("select handle from directory_members where handle = 'shared'");
    expect(members.rows).toHaveLength(1);
    const constraints = await current.query<{ conname: string }>(
      "select conname from pg_constraint where conname in ('projects_slug_key', 'assignment_groups_slug_key', 'directory_members_handle_key')",
    );
    expect(constraints.rows.map((row) => row.conname).sort()).toEqual([
      "assignment_groups_slug_key",
      "directory_members_handle_key",
      "projects_slug_key",
    ]);
    await current.close();
  });
});
