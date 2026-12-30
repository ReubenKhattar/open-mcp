import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  decryptBackup,
  prepareDatabase,
  readBackupFile,
  type DbClient,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS } from "../src/index.js";
import {
  HOOK,
  WORK_SPACE_ID,
  migrateCurrent,
  migratePreV2,
  openMemoryDb,
  seedCrossSpaceRows,
  seedPopulatedPreV2,
} from "./spaces-fixture.js";

const SPACE_TABLES = [
  "board_notes",
  "directory_members",
  "assignment_groups",
  "group_members",
  "projects",
  "note_hooks",
  "webhook_deliveries",
  "board_change_log",
  "record_activities",
  "record_links",
  "mcp_keys",
  "mcp_key_events",
  "mcp_oauth_tokens",
  "mcp_oauth_codes",
] as const;

describe("Space schema and default-Space backfill", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function db(): Promise<DbClient> {
    const client = await openMemoryDb();
    opened.push(client);
    return client;
  }

  it("seeds the default Space spc_default / Default / default", async () => {
    const client = await db();
    await migrateCurrent(client);
    const rows = await client.query<{ id: string; name: string; slug: string; version: number }>(
      "select id, name, slug, version from spaces",
    );
    expect(rows.rows).toEqual([
      expect.objectContaining({ id: "spc_default", name: "Default", slug: "default", version: 1 }),
    ]);
  });

  it("backfills every populated pre-v2 row onto spc_default without dropping data", async () => {
    const client = await db();
    await migratePreV2(client);
    const seeded = await seedPopulatedPreV2(client);
    await migrateCurrent(client);

    for (const table of SPACE_TABLES) {
      const missing = await client.query<{ count: string }>(
        `select count(*)::text as count from ${table} where space_id is null or space_id = '' or space_id <> 'spc_default'`,
      );
      expect(missing.rows[0]?.count, table).toBe("0");
    }

    const note = await client.query<{ title: string; body: string; assigned_to_id: string }>(
      "select title, body, assigned_to_id from board_notes where id = $1",
      [seeded.noteId],
    );
    expect(note.rows[0]).toMatchObject({
      title: "Keep this record",
      body: "Body stays",
      assigned_to_id: seeded.memberId,
    });

    const key = await client.query<{ label: string; space_id: string }>(
      "select label, space_id from mcp_keys where id = $1",
      [seeded.keyId],
    );
    expect(key.rows[0]).toMatchObject({ label: "legacy-bot", space_id: "spc_default" });
  });

  it("migrates OAuth access tokens and authorization codes onto the default Space", async () => {
    const client = await db();
    await migratePreV2(client);
    const seeded = await seedPopulatedPreV2(client);
    await migrateCurrent(client);

    const token = await client.query<{ space_id: string }>(
      "select space_id from mcp_oauth_tokens where user_id = 'alice'",
    );
    const code = await client.query<{ space_id: string }>(
      "select space_id from mcp_oauth_codes where code_hash = $1",
      [seeded.oauthCodeHash],
    );
    expect(token.rows[0]?.space_id).toBe("spc_default");
    expect(code.rows[0]?.space_id).toBe("spc_default");
  });

  it("lets the same handle, project slug, and group slug exist in two Spaces", async () => {
    const client = await db();
    await migrateCurrent(client);
    const ids = await seedCrossSpaceRows(client);
    const handles = await client.query<{ space_id: string }>(
      "select space_id from directory_members where lower(handle) = 'shared' order by space_id",
    );
    expect(handles.rows.map((row) => row.space_id)).toEqual(["spc_default", WORK_SPACE_ID]);
    const projects = await client.query("select id from projects where slug = 'inbox'");
    const groups = await client.query("select id from assignment_groups where slug = 'ops'");
    expect(projects.rows).toHaveLength(2);
    expect(groups.rows).toHaveLength(2);
    expect(ids.defaultMemberId).toBeTruthy();
  });

  it("rejects a duplicate handle inside one Space", async () => {
    const client = await db();
    await migrateCurrent(client);
    await seedCrossSpaceRows(client);
    await expect(
      client.query(
        `insert into directory_members (id, name, handle, kind, space_id)
         values ('dup-handle', 'Other', 'shared', 'bot', 'spc_default')`,
      ),
    ).rejects.toThrow();
  });

  it("writes the pre-migration backup before notes_0009_spaces runs", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-space-bak-"));
    const client = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    opened.push(client);
    await migratePreV2(client);
    await seedPopulatedPreV2(client);

    const before = await client.query<{ id: string }>(
      "select id from open_mcp_migrations order by id",
    );
    expect(before.rows.map((row) => row.id)).not.toContain("notes_0009_spaces");

    const prepared = await prepareDatabase({
      db: client,
      migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
      stateDir,
      backupDir: join(stateDir, "backups"),
      hookKey: HOOK,
    });
    expect(prepared.backupPath).toBeTruthy();
    const header = readBackupFile(prepared.backupPath!);
    expect(header.reason).toBe("pre_migration");
    const snapshot = decryptBackup(header, HOOK);
    expect(snapshot.tables.spaces).toBeUndefined();
    expect(snapshot.tables.board_notes?.some((row) => row.id === "note-pre-v2")).toBe(true);
    expect(snapshot.tables.board_notes?.[0] && "space_id" in snapshot.tables.board_notes[0]).toBe(false);

    const applied = await client.query<{ id: string }>(
      "select id from open_mcp_migrations where id = 'notes_0009_spaces'",
    );
    expect(applied.rows).toHaveLength(1);
    expect(readdirSync(join(stateDir, "backups")).some((name) => name.endsWith(".json"))).toBe(true);
  });

  it("does not start Space migrations when the pre-migration backup fails", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "omcp-space-bak-fail-"));
    const client = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
    opened.push(client);
    await migratePreV2(client);
    await seedPopulatedPreV2(client);

    await expect(
      prepareDatabase({
        db: client,
        migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
        stateDir,
        backupDir: join(stateDir, "backups"),
        hookKey: "open-mcp-local-dev-hook-encryption-key",
      }),
    ).rejects.toThrow("Set OPEN_MCP_HOOK_KEY before backing up.");

    const applied = await client.query<{ id: string }>(
      "select id from open_mcp_migrations where id in ('notes_0009_spaces', 'notes_0010_space_columns')",
    );
    expect(applied.rows).toHaveLength(0);
    await expect(client.query("select id from spaces")).rejects.toThrow();
  });

  it("runs notes_0010 on a PR 1 DB with dangling references and comma-separated watch_list values", async () => {
    const client = await db();
    await migratePreV2(client);
    await seedPopulatedPreV2(client);
    await client.query(
      `insert into directory_members (id, name, handle, kind, role)
       values ('member-watch-b', 'Casey', 'casey', 'user', '')`,
    );
    await client.query(
      `insert into board_notes
         (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by,
          caller_id, assigned_to_id, watch_list, group_id, parent_id)
       values
         ('note-dangling', 'Dangling refs', 'Body', 'Inbox', 'Notes', '', '', 'task', '',
          'open', 'normal', '', 'missing-caller', 'missing-assignee', 'member-pre-v2,member-watch-b',
          'missing-group', 'missing-parent')`,
    );
    await client.query(
      `insert into record_links (id, from_id, to_id, kind)
       values ('lnk-dangling', 'note-dangling', 'missing-target', 'related_to')`,
    );
    await client.query(
      `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, member_id)
       values ('key-dangling', 'dangling', '', 'hash-dangling-member', 'omcp_dang', 'active', 'test', 'missing-member')`,
    );

    await expect(migrateCurrent(client)).resolves.toBeUndefined();

    const applied = await client.query<{ id: string }>(
      "select id from open_mcp_migrations where id = 'notes_0010_space_columns'",
    );
    expect(applied.rows).toHaveLength(1);

    const dangling = await client.query<{
      assigned_to_id: string | null;
      group_id: string | null;
      parent_id: string | null;
      caller_id: string | null;
    }>("select assigned_to_id, group_id, parent_id, caller_id from board_notes where id = 'note-dangling'");
    expect(dangling.rows[0]?.assigned_to_id ?? null).toBeNull();
    expect(dangling.rows[0]?.group_id ?? null).toBeNull();
    expect(dangling.rows[0]?.parent_id ?? null).toBeNull();

    const watchers = await client.query<{ member_id: string }>(
      "select member_id from record_watchers where record_id = 'note-dangling' order by member_id",
    );
    expect(watchers.rows.map((row) => row.member_id)).toEqual(["member-pre-v2", "member-watch-b"]);

    const links = await client.query("select id from record_links where id = 'lnk-dangling'");
    expect(links.rows.length).toBeLessThanOrEqual(1);

    const key = await client.query<{ member_id: string | null }>(
      "select member_id from mcp_keys where id = 'key-dangling'",
    );
    expect(key.rows[0]?.member_id ?? null).toBeNull();
  });
});

describe("composite foreign keys keep references inside one Space", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function ready() {
    const client = await openMemoryDb();
    opened.push(client);
    await migrateCurrent(client);
    const ids = await seedCrossSpaceRows(client);
    return { client, ids };
  }

  it("rejects a cross-Space assignee", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query("update board_notes set assigned_to_id = $1 where id = $2", [
        ids.workMemberId,
        ids.defaultNoteId,
      ]),
    ).rejects.toThrow();
  });

  it("rejects a cross-Space group", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query("update board_notes set group_id = $1 where id = $2", [ids.workGroupId, ids.defaultNoteId]),
    ).rejects.toThrow();
  });

  it("rejects a cross-Space project", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query("update board_notes set project_id = $1, project = 'Inbox' where id = $2", [
        ids.workProjectId,
        ids.defaultNoteId,
      ]),
    ).rejects.toThrow();
  });

  it("rejects a cross-Space parent", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query("update board_notes set parent_id = $1 where id = $2", [ids.workNoteId, ids.defaultNoteId]),
    ).rejects.toThrow();
  });

  it("rejects a cross-Space link", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query(
        `insert into record_links (id, from_id, to_id, kind, space_id)
         values ('lnk-cross', $1, $2, 'related_to', 'spc_default')`,
        [ids.defaultNoteId, ids.workNoteId],
      ),
    ).rejects.toThrow();
  });

  it("rejects a cross-Space watcher", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query(
        `insert into record_watchers (space_id, record_id, member_id)
         values ('spc_default', $1, $2)`,
        [ids.defaultNoteId, ids.workMemberId],
      ),
    ).rejects.toThrow();
  });

  it("rejects a key whose bound member is in another Space", async () => {
    const { client, ids } = await ready();
    await expect(
      client.query(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, member_id, space_id)
         values ('key-cross', 'cross', '', 'hash-cross-space', 'omcp_cross', 'active', 'test', $1, 'spc_default')`,
        [ids.workMemberId],
      ),
    ).rejects.toThrow();
  });
});
