import { sha256Hex, type DbClient } from "@open-mcp/core";

export const WORK_SPACE_ID = "spc_work";
export const WORK_SPACE_SLUG = "work";
export const DEFAULT_SPACE_ID = "spc_default";

export async function insertWorkSpace(db: DbClient): Promise<void> {
  await db.query(
    `insert into spaces (id, name, slug, version)
     values ($1, 'Work', $2, 1)
     on conflict (id) do nothing`,
    [WORK_SPACE_ID, WORK_SPACE_SLUG],
  );
}

export async function seedIsolatedSpaces(db: DbClient): Promise<{
  defaultNoteId: string;
  workNoteId: string;
  defaultMemberId: string;
  workMemberId: string;
  defaultGroupId: string;
  workGroupId: string;
  defaultProjectId: string;
  workProjectId: string;
  defaultHookId: string;
  workHookId: string;
  defaultKeyId: string;
  workKeyId: string;
  defaultDeliveryId: string;
  workDeliveryId: string;
}> {
  await insertWorkSpace(db);
  const ids = {
    defaultNoteId: "note-default-iso",
    workNoteId: "note-work-iso",
    defaultMemberId: "member-default-iso",
    workMemberId: "member-work-iso",
    defaultGroupId: "group-default-iso",
    workGroupId: "group-work-iso",
    defaultProjectId: "project-default-iso",
    workProjectId: "project-work-iso",
    defaultHookId: "hook-default-iso",
    workHookId: "hook-work-iso",
    defaultKeyId: "key-default-iso",
    workKeyId: "key-work-iso",
    defaultDeliveryId: "del-default-iso",
    workDeliveryId: "del-work-iso",
  };

  await db.query(
    `insert into directory_members (id, name, handle, kind, role, space_id)
     values ($1, 'Default Bot', 'default-bot', 'bot', '', 'spc_default'),
            ($2, 'Work Bot', 'work-bot', 'bot', '', $3)`,
    [ids.defaultMemberId, ids.workMemberId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into assignment_groups (id, name, slug, description, space_id)
     values ($1, 'Default Ops', 'default-ops', '', 'spc_default'),
            ($2, 'Work Ops', 'work-ops', '', $3)`,
    [ids.defaultGroupId, ids.workGroupId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into group_members (id, group_id, member_id, space_id)
     values ('gm-default-iso', $1, $2, 'spc_default'),
            ('gm-work-iso', $3, $4, $5)`,
    [ids.defaultGroupId, ids.defaultMemberId, ids.workGroupId, ids.workMemberId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into projects (id, name, slug, description, space_id)
     values ($1, 'Default Inbox', 'default-inbox', '', 'spc_default'),
            ($2, 'Work Inbox', 'work-inbox', '', $3)`,
    [ids.defaultProjectId, ids.workProjectId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into board_notes
       (id, title, body, project, folder, source, tags, kind, status, priority, space_id, project_id,
        assigned_to_id, caller_id, group_id, due_at)
     values
       ($1, 'Default isolation', 'unique-default-token', 'Default Inbox', 'Notes', '', 'alpha', 'task', 'open', 'normal',
        'spc_default', $3, $5, $5, $7, '2020-01-01T00:00:00.000Z'),
       ($2, 'Work isolation', 'unique-work-token', 'Work Inbox', 'Notes', '', 'beta', 'task', 'open', 'normal',
        $4, $6, $8, $8, $9, '2020-01-01T00:00:00.000Z')`,
    [
      ids.defaultNoteId,
      ids.workNoteId,
      ids.defaultProjectId,
      WORK_SPACE_ID,
      ids.defaultMemberId,
      ids.workProjectId,
      ids.defaultGroupId,
      ids.workMemberId,
      ids.workGroupId,
    ],
  );
  await db.query(
    `insert into record_activities (id, record_id, kind, summary, space_id)
     values ('act-default-iso', $1, 'created', 'Created default', 'spc_default'),
            ('act-work-iso', $2, 'created', 'Created work', $3)`,
    [ids.defaultNoteId, ids.workNoteId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into note_hooks (id, environment, name, url, space_id)
     values ($1, 'all', 'Default hook', 'https://example.com/default', 'spc_default'),
            ($2, 'all', 'Work hook', 'https://example.com/work', $3)`,
    [ids.defaultHookId, ids.workHookId, WORK_SPACE_ID],
  );
  await db.query(
    `insert into webhook_deliveries
       (id, target_type, target_id, target_name, target_url, event, record_id, ok, attempt_count, space_id, status)
     values
       ($1, 'global', $3, 'Default hook', 'https://example.com/default', 'created', $5, false, 1, 'spc_default', 'dead'),
       ($2, 'global', $4, 'Work hook', 'https://example.com/work', 'created', $6, false, 1, $7, 'dead')`,
    [
      ids.defaultDeliveryId,
      ids.workDeliveryId,
      ids.defaultHookId,
      ids.workHookId,
      ids.defaultNoteId,
      ids.workNoteId,
      WORK_SPACE_ID,
    ],
  );
  await db.query(
    `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, member_id, space_id)
     values
       ($1, 'default-key', '', $3, 'omcp_default', 'active', 'test', $5, 'spc_default'),
       ($2, 'work-key', '', $4, 'omcp_workxxx', 'active', 'test', $6, $7)`,
    [
      ids.defaultKeyId,
      ids.workKeyId,
      sha256Hex("omcp_default_isolation_token"),
      sha256Hex("omcp_work_isolation_token"),
      ids.defaultMemberId,
      ids.workMemberId,
      WORK_SPACE_ID,
    ],
  );
  await db.query(
    `insert into board_change_log (record_id, change_kind, title, status, space_id)
     values ($1, 'created', 'Default isolation', 'open', 'spc_default'),
            ($2, 'created', 'Work isolation', 'open', $3)`,
    [ids.defaultNoteId, ids.workNoteId, WORK_SPACE_ID],
  );
  return ids;
}
