import {
  CORE_MIGRATIONS,
  createDbClient,
  runMigrations,
  sha256Hex,
  type DbClient,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS } from "../src/index.js";

export const HOOK = "unit-test-secret-encryption-key-2026";
export const WORK_SPACE_ID = "spc_work";
export const WORK_SPACE_SLUG = "work";

export const PRE_V2_MIGRATIONS = [
  ...CORE_MIGRATIONS,
  ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0009"),
];

export async function openMemoryDb(): Promise<DbClient> {
  return createDbClient({ pgliteDataDir: "memory://" });
}

export async function migratePreV2(db: DbClient): Promise<void> {
  await runMigrations(db, PRE_V2_MIGRATIONS);
}

export async function migrateCurrent(db: DbClient): Promise<void> {
  await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
}

export async function insertWorkSpace(db: DbClient): Promise<void> {
  await db.query(
    `insert into spaces (id, name, slug, version)
     values ($1, 'Work', $2, 1)
     on conflict (id) do nothing`,
    [WORK_SPACE_ID, WORK_SPACE_SLUG],
  );
}

export async function seedPopulatedPreV2(db: DbClient): Promise<{
  noteId: string;
  memberId: string;
  groupId: string;
  projectId: string;
  keyId: string;
  keyToken: string;
  oauthToken: string;
  oauthCodeHash: string;
}> {
  const noteId = "note-pre-v2";
  const memberId = "member-pre-v2";
  const groupId = "group-pre-v2";
  const projectId = "project-pre-v2";
  const keyId = "key-pre-v2";
  const keyToken = "omcp_pre_v2_upgrade_token_value";
  const oauthToken = "omcp_oauth_pre_v2_token_value";
  const oauthCodeHash = sha256Hex("omcp_code_pre_v2");

  await db.query(
    `insert into projects (id, name, slug, description)
     values ($1, 'Inbox', 'inbox', '')`,
    [projectId],
  );
  await db.query(
    `insert into assignment_groups (id, name, slug, description)
     values ($1, 'Ops', 'ops', '')`,
    [groupId],
  );
  await db.query(
    `insert into directory_members (id, name, handle, kind, role)
     values ($1, 'Alfred', 'alfred', 'bot', 'Chief of Staff')`,
    [memberId],
  );
  await db.query(
    `insert into group_members (id, group_id, member_id)
     values ('gm-pre-v2', $1, $2)`,
    [groupId, memberId],
  );
  await db.query(
    `insert into board_notes
       (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by,
        caller_id, assigned_to_id, watch_list, group_id)
     values ($1, 'Keep this record', 'Body stays', 'Inbox', 'Notes', 'legacy', 'alpha', 'task', 'Ops',
             'open', 'high', '', $2, $2, $3, $4)`,
    [noteId, memberId, JSON.stringify([memberId]), groupId],
  );
  await db.query(
    `insert into record_activities (id, record_id, kind, summary, body)
     values ('act-pre-v2', $1, 'created', 'Created', '')`,
    [noteId],
  );
  await db.query(
    `insert into record_links (id, from_id, to_id, kind)
     values ('lnk-pre-v2', $1, $1, 'related_to')`,
    [noteId],
  );
  await db.query(
    `insert into note_hooks (id, environment, name, url)
     values ('hook-pre-v2', 'all', 'Global', 'https://example.com/hook')`,
  );
  await db.query(
    `insert into webhook_deliveries
       (id, target_type, target_id, target_name, target_url, event, record_id, ok, attempt_count)
     values ('del-pre-v2', 'global', 'hook-pre-v2', 'Global', 'https://example.com/hook', 'created', $1, true, 1)`,
    [noteId],
  );
  await db.query(
    `insert into board_change_log (record_id, change_kind, title, status)
     values ($1, 'created', 'Keep this record', 'open')`,
    [noteId],
  );
  await db.query(
    `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, member_id)
     values ($1, 'legacy-bot', 'keep me', $2, 'omcp_pre_v2', 'active', 'test', $3)`,
    [keyId, sha256Hex(keyToken), memberId],
  );
  await db.query(
    `insert into mcp_key_events (id, key_id, key_label, kind, tool, ok)
     values ('evt-pre-v2', $1, 'legacy-bot', 'created', '', true)`,
    [keyId],
  );
  await db.query(
    `insert into mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method)
     values ('omcp_client_pre_v2', 'Legacy Client', '["http://localhost:9999/callback"]', 'none')`,
  );
  await db.query(
    `insert into mcp_oauth_codes
       (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
     values ($1, 'omcp_client_pre_v2', 'alice', 'http://localhost:9999/callback', 'challenge-challenge-challenge-12', $2)`,
    [oauthCodeHash, new Date(Date.now() + 60_000).toISOString()],
  );
  await db.query(
    `insert into mcp_oauth_tokens (token_hash, user_id, client_id, expires_at)
     values ($1, 'alice', 'omcp_client_pre_v2', $2)`,
    [sha256Hex(oauthToken), new Date(Date.now() + 86_400_000).toISOString()],
  );

  return { noteId, memberId, groupId, projectId, keyId, keyToken, oauthToken, oauthCodeHash };
}

export async function seedCrossSpaceRows(db: DbClient): Promise<{
  defaultNoteId: string;
  workNoteId: string;
  defaultMemberId: string;
  workMemberId: string;
  defaultGroupId: string;
  workGroupId: string;
  defaultProjectId: string;
  workProjectId: string;
}> {
  await insertWorkSpace(db);
  const ids = {
    defaultNoteId: "note-default",
    workNoteId: "note-work",
    defaultMemberId: "member-default",
    workMemberId: "member-work",
    defaultGroupId: "group-default",
    workGroupId: "group-work",
    defaultProjectId: "project-default",
    workProjectId: "project-work",
  };

  await db.query(
    `insert into directory_members (id, name, handle, kind, role, space_id)
     values ($1, 'Default Bot', 'shared', 'bot', '', 'spc_default'),
            ($2, 'Work Bot', 'shared', 'bot', '', $3)`,
    [ids.defaultMemberId, ids.workMemberId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into assignment_groups (id, name, slug, description, space_id)
     values ($1, 'Ops', 'ops', '', 'spc_default'),
            ($2, 'Ops', 'ops', '', $3)`,
    [ids.defaultGroupId, ids.workGroupId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into projects (id, name, slug, description, space_id)
     values ($1, 'Inbox', 'inbox', '', 'spc_default'),
            ($2, 'Inbox', 'inbox', '', $3)`,
    [ids.defaultProjectId, ids.workProjectId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into board_notes
       (id, title, body, project, folder, source, tags, kind, status, priority, space_id, project_id)
     values ($1, 'Default secret', 'only default', 'Inbox', 'Notes', '', '', 'task', 'open', 'normal', 'spc_default', $3),
            ($2, 'Work secret', 'only work', 'Inbox', 'Notes', '', '', 'task', 'open', 'normal', $4, $5)`,
    [ids.defaultNoteId, ids.workNoteId, ids.defaultProjectId, WORK_SPACE_ID, ids.workProjectId],
  );
  return ids;
}
