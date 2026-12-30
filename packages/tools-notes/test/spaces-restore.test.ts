import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  restoreBackup,
  writeBackup,
  type DbClient,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

const HOOK = "unit-test-secret-encryption-key-2026";

describe("Space-aware backup restore", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  it("restores spaces before space_id foreign keys and keeps default-Space rows", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-space-restore-"));
    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    opened.push(db);
    await prepareDatabase({
      db,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
    });
    const store = new NotesStore(db, { hookSecret: HOOK, defaultProject: "Inbox" });
    const note = await store.createNote({ title: "Space restore card", body: "keep space_id" });
    const file = await writeBackup({
      db,
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });

    const freshDir = mkdtempSync(join(tmpdir(), "omcp-space-restore-fresh-"));
    const fresh = await createDbClient({ pgliteDataDir: join(freshDir, "db") });
    opened.push(fresh);
    await prepareDatabase({
      db: fresh,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir: freshDir,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
    });

    await restoreBackup({
      db: fresh,
      stateDir: freshDir,
      backupPath: file,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
      keepKeysInactive: true,
    });

    const spaces = await fresh.query<{ id: string }>("select id from spaces where id = 'spc_default'");
    expect(spaces.rows).toHaveLength(1);
    const restored = await fresh.query<{ id: string; space_id: string; title: string }>(
      "select id, space_id, title from board_notes where id = $1",
      [note.id],
    );
    expect(restored.rows[0]).toMatchObject({ id: note.id, space_id: "spc_default", title: "Space restore card" });

    const after = new NotesStore(fresh, { hookSecret: HOOK, defaultProject: "Inbox" });
    const created = await after.createNote({ title: "After Space restore", body: "new row" });
    expect(created.title).toBe("After Space restore");
  });

  it("round-trips assignees, groups, group members, parent/child records, and links", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-space-restore-fk-"));
    const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    opened.push(db);
    await prepareDatabase({
      db,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
    });
    const store = new NotesStore(db, { hookSecret: HOOK, defaultProject: "Inbox" });
    const member = await store.createMember({ name: "Casey", handle: "casey", kind: "user" });
    const group = await store.createGroup({ name: "Ops" });
    await store.addGroupMember(group.id, member.id, group.version);
    const parent = await store.createNote({
      id: "note-parent-zzz",
      title: "Parent restore card",
      body: "parent",
      kind: "task",
      assignedToId: member.id,
      groupId: group.id,
      watchList: [member.id],
    });
    const child = await store.createNote({
      id: "note-child-aaa",
      title: "Child restore card",
      body: "child",
      kind: "task",
      parentId: parent.id,
      assignedToId: member.id,
    });
    const related = await store.createNote({
      id: "note-related-mmm",
      title: "Related restore card",
      body: "related",
      kind: "task",
    });
    await store.linkRecords(child.id, related.id, "related_to");
    await db.query(
      `insert into record_watchers (space_id, record_id, member_id)
       values ('spc_default', $1, $2)
       on conflict do nothing`,
      [parent.id, member.id],
    );

    const file = await writeBackup({
      db,
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });

    const freshDir = mkdtempSync(join(tmpdir(), "omcp-space-restore-fk-fresh-"));
    const fresh = await createDbClient({ pgliteDataDir: join(freshDir, "db") });
    opened.push(fresh);
    await prepareDatabase({
      db: fresh,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir: freshDir,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
    });

    await restoreBackup({
      db: fresh,
      stateDir: freshDir,
      backupPath: file,
      backupDir: join(freshDir, "backups"),
      hookKey: HOOK,
      keepKeysInactive: true,
    });

    const restoredParent = await fresh.query<{
      assigned_to_id: string | null;
      group_id: string | null;
      parent_id: string | null;
    }>("select assigned_to_id, group_id, parent_id from board_notes where id = $1", [parent.id]);
    expect(restoredParent.rows[0]).toMatchObject({
      assigned_to_id: member.id,
      group_id: group.id,
      parent_id: null,
    });
    const restoredChild = await fresh.query<{ parent_id: string | null; assigned_to_id: string | null }>(
      "select parent_id, assigned_to_id from board_notes where id = $1",
      [child.id],
    );
    expect(restoredChild.rows[0]).toMatchObject({ parent_id: parent.id, assigned_to_id: member.id });
    const roster = await fresh.query<{ group_id: string; member_id: string }>(
      "select group_id, member_id from group_members where group_id = $1 and member_id = $2",
      [group.id, member.id],
    );
    expect(roster.rows).toHaveLength(1);
    const links = await fresh.query<{ from_id: string; to_id: string; kind: string }>(
      "select from_id, to_id, kind from record_links where from_id = $1 and to_id = $2",
      [child.id, related.id],
    );
    expect(links.rows[0]).toMatchObject({ from_id: child.id, to_id: related.id, kind: "related_to" });
    const watchers = await fresh.query<{ member_id: string }>(
      "select member_id from record_watchers where record_id = $1",
      [parent.id],
    );
    expect(watchers.rows.map((row) => row.member_id)).toContain(member.id);
  });
});
