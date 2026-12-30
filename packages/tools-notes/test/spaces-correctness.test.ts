import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiKeyStore,
  ensureDenylist,
  McpToolRegistry,
  readDenylist,
  runWithSpace,
  type DbClient,
} from "@open-mcp/core";
import { createNotesToolModule, NotesStore } from "../src/index.js";
import { HOOK, migrateCurrent, migratePreV2, openMemoryDb, seedPopulatedPreV2 } from "./spaces-fixture.js";

describe("Space correctness: groups, members, projects, and title lookup", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function currentStore(options: { stateDir?: string } = {}): Promise<{ db: DbClient; store: NotesStore }> {
    const db = await openMemoryDb();
    opened.push(db);
    await migrateCurrent(db);
    const store = new NotesStore(db, {
      hookSecret: HOOK,
      defaultProject: "Inbox",
      revocation: options.stateDir ? { stateDir: options.stateDir, hookKey: HOOK } : undefined,
    });
    return { db, store };
  }

  it("deletes a group that still has members and clears record group_id", async () => {
    const { db, store } = await currentStore();
    const member = await store.createMember({ name: "Casey", handle: "casey", kind: "user" });
    const group = await store.createGroup({ name: "Ops" });
    await store.addGroupMember(group.id, member.id, group.version);
    const note = await store.createNote({
      title: "Grouped work",
      body: "keep",
      kind: "task",
      groupId: group.id,
      audience: group.name,
    });

    const currentGroup = await store.getGroup(group.id);
    const deleted = await store.deleteGroup(group.id, currentGroup!.version);
    expect(deleted?.id).toBe(group.id);
    expect(await store.findGroup(group.id)).toBeNull();
    const roster = await db.query("select id from group_members where group_id = $1", [group.id]);
    expect(roster.rows).toHaveLength(0);
    const row = await db.query<{ group_id: string | null }>("select group_id from board_notes where id = $1", [note.id]);
    expect(row.rows[0]?.group_id ?? null).toBeNull();
  });

  it("deletes a member who watched a pre-upgrade record", async () => {
    const db = await openMemoryDb();
    opened.push(db);
    await migratePreV2(db);
    const seeded = await seedPopulatedPreV2(db);
    await migrateCurrent(db);
    const watchers = await db.query<{ member_id: string }>(
      "select member_id from record_watchers where record_id = $1",
      [seeded.noteId],
    );
    expect(watchers.rows.map((row) => row.member_id)).toContain(seeded.memberId);

    const store = new NotesStore(db, { hookSecret: HOOK, defaultProject: "Inbox" });
    const seededMember = await store.getMemberById(seeded.memberId);
    const deleted = await store.deleteMember(seeded.memberId, { revokeKeys: true, expectedVersion: seededMember!.version });
    expect(deleted?.member.id).toBe(seeded.memberId);
    expect(await store.getMemberById(seeded.memberId)).toBeNull();
    const leftover = await db.query("select member_id from record_watchers where member_id = $1", [seeded.memberId]);
    expect(leftover.rows).toHaveLength(0);
    const note = await store.getNoteById(seeded.noteId);
    expect(note?.watchList ?? []).not.toContain(seeded.memberId);
  });

  it("leaves the denylist unchanged when deleteMember fails", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-delete-denylist-"));
    ensureDenylist(stateDir, [], true);
    const { db, store } = await currentStore({ stateDir });
    const member = await store.createMember({ name: "Bound Bot", handle: "bound-bot", kind: "bot" });
    const keys = new ApiKeyStore(db, { stateDir, hookKey: HOOK });
    const bound = await keys.createKey({ label: "bound-bot", memberId: member.id });
    const before = readDenylist(stateDir);
    expect(before?.entries ?? []).toEqual([]);

    await db.query(`
      create or replace function fail_member_delete() returns trigger as $$
      begin
        raise exception 'member delete blocked';
      end;
      $$ language plpgsql;
    `);
    await db.query(`
      create trigger fail_member_delete
      before delete on directory_members
      for each row execute function fail_member_delete();
    `);

    await expect(store.deleteMember(member.id, { revokeKeys: true, expectedVersion: member.version })).rejects.toThrow(/member delete blocked|Failed query|blocked/i);
    expect(await store.getMemberById(member.id)).not.toBeNull();
    const after = readDenylist(stateDir);
    expect(after?.entries ?? []).toEqual([]);
    expect(after?.entries.some((entry) => entry.id === bound.key.id)).toBeFalsy();
    const key = (await keys.listKeys()).find((item) => item.id === bound.key.id);
    expect(key?.status).toBe("active");
  });

  it("keeps project_id in sync when updateNote or import changes project", async () => {
    const { db, store } = await currentStore();
    const launch = await store.createProject({ name: "Launch" });
    const note = await store.createNote({ title: "Inbox card", body: "move me", project: "Inbox" });
    const created = await db.query<{ project_id: string | null }>("select project_id from board_notes where id = $1", [note.id]);
    expect(created.rows[0]?.project_id).toBeTruthy();

    const updated = await store.updateNote(note.id, { project: "Launch" });
    expect(updated.project).toBe("Launch");
    const afterUpdate = await db.query<{ project: string; project_id: string | null }>(
      "select project, project_id from board_notes where id = $1",
      [note.id],
    );
    expect(afterUpdate.rows[0]).toMatchObject({ project: "Launch", project_id: launch.id });

    const importedId = "note-imported-project";
    const imported = await store.importBoard([
      {
        id: importedId,
        title: "Imported launch card",
        body: "from export",
        project: "Launch",
        updatedAt: new Date().toISOString(),
      },
    ]);
    expect(imported.imported).toBe(1);
    const afterImport = await db.query<{ project: string; project_id: string | null }>(
      "select project, project_id from board_notes where id = $1",
      [importedId],
    );
    expect(afterImport.rows[0]).toMatchObject({ project: "Launch", project_id: launch.id });
  });

  it("falls back to a title match inside the current Space", async () => {
    const { db, store } = await currentStore();
    await db.query(
      `insert into spaces (id, name, slug, version)
       values ('spc_work', 'Work', 'work', 1)
       on conflict (id) do nothing`,
    );
    const local = await store.createNote({
      id: "note-default-title",
      title: "note-looks-like-id",
      body: "default title",
      kind: "task",
    });
    await db.query(
      `insert into projects (id, name, slug, description, space_id)
       values ('project-work-inbox', 'Inbox', 'inbox', '', 'spc_work')`,
    );
    await db.query(
      `insert into board_notes
         (id, title, body, project, folder, source, tags, kind, status, priority, space_id, project_id)
       values
         ('note-work-title', 'Work only title', 'work', 'Inbox', 'Notes', '', '', 'task', 'open', 'normal', 'spc_work', 'project-work-inbox'),
         ('note-work-shadow', 'note-looks-like-id', 'work shadow', 'Inbox', 'Notes', '', '', 'task', 'open', 'normal', 'spc_work', 'project-work-inbox')`,
    );

    const registry = new McpToolRegistry();
    registry.register(createNotesToolModule(store));
    const ctx = { identity: { kind: "api_key" as const, id: "k", label: "tester" } };

    const byTitle = await registry.callTool("read_note", { name: "note-looks-like-id" }, ctx);
    expect(byTitle.text).toContain(local.id);
    expect(byTitle.text).not.toContain("note-work-shadow");

    const missing = await registry.callTool("read_note", { name: "Work only title" }, ctx);
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/not found/i);

    const work = await runWithSpace("spc_work", () => registry.callTool("read_note", { name: "Work only title" }, ctx));
    expect(work.text).toContain("note-work-title");
    const workShadow = await runWithSpace("spc_work", () =>
      registry.callTool("read_note", { name: "note-looks-like-id" }, ctx),
    );
    expect(workShadow.text).toContain("note-work-shadow");
    expect(workShadow.text).not.toContain(local.id);
  });

  it("rolls back the whole import when a later record uses a foreign-Space id", async () => {
    const { db, store } = await currentStore();
    await db.query(
      `insert into spaces (id, name, slug, version)
       values ('spc_work', 'Work', 'work', 1)
       on conflict (id) do nothing`,
    );
    const foreign = await store.createNote({
      id: "note-default-owned",
      title: "Default owned",
      body: "stay",
      kind: "task",
    });
    await expect(runWithSpace("spc_work", () => store.importBoard([
      {
        id: "note-work-first",
        title: "Should not land",
        body: "partial",
        updatedAt: new Date().toISOString(),
      },
      {
        id: foreign.id,
        title: "Hijack default id",
        updatedAt: new Date().toISOString(),
      },
    ]))).rejects.toThrow(/record id already exists/i);
    const leaked = await db.query<{ id: string }>("select id from board_notes where id = 'note-work-first'");
    expect(leaked.rows).toHaveLength(0);
    const kept = await db.query<{ title: string; space_id: string }>(
      "select title, space_id from board_notes where id = $1",
      [foreign.id],
    );
    expect(kept.rows[0]).toMatchObject({ title: "Default owned", space_id: "spc_default" });
  });
});
