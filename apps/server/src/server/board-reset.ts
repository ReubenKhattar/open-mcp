import { basename } from "node:path";
import {
  appendRevocations,
  backupDir,
  DEFAULT_SPACE_ID,
  listSpaces,
  runWithSpace,
  usableHookKey,
  writeBackup,
  type DbClient,
} from "@open-mcp/core";
import type { NotesStore } from "@open-mcp/tools-notes";

export { DEFAULT_SPACE_ID };
export const DEFAULT_SPACE_NAME = "Default";
export const BOARD_RESET_CONFIRM = "RESET";

type DeliveryStore = NotesStore & {
  cancelSpaceDeliveries?: (spaceId: string, reason?: string) => Promise<number>;
};

const SPACE_TABLES = [
  "record_watchers",
  "record_links",
  "record_activities",
  "webhook_deliveries",
  "board_change_log",
  "board_notes",
  "group_members",
  "note_hooks",
  "assignment_groups",
  "projects",
  "labels",
  "mcp_key_events",
  "mcp_keys",
  "mcp_oauth_tokens",
  "mcp_oauth_codes",
  "directory_members",
] as const;

export async function cancelDeliveriesForReset(
  notesStore: NotesStore,
  db: DbClient,
  spaceId: string,
): Promise<void> {
  const cancel = (notesStore as DeliveryStore).cancelSpaceDeliveries;
  if (typeof cancel === "function") {
    await cancel.call(notesStore, spaceId, "space_reset");
    return;
  }
  // PR 7's cancelSpaceDeliveries replaces this fallback after the rebase.
  await db.query(
    `update webhook_deliveries
        set status = 'dead',
            dead_reason = 'space_reset',
            next_attempt_at = null,
            ok = false
      where space_id = $1
        and status in ('pending', 'retrying')`,
    [spaceId],
  );
}

async function tableExists(db: DbClient, table: string): Promise<boolean> {
  const res = await db.query<{ exists: boolean }>(
    `select exists (
       select 1 from information_schema.tables
        where table_schema = 'public' and table_name = $1
     ) as exists`,
    [table],
  );
  return Boolean(res.rows[0]?.exists);
}

async function denylistRevokedKeys(
  db: DbClient,
  stateDir: string,
  hookKey: string | undefined,
  spaceId?: string,
): Promise<void> {
  const rows = spaceId
    ? await db.query<{ id: string; token_hash: string }>(
        `select id, token_hash from mcp_keys
          where space_id = $1 and (status = 'revoked' or revoked_at is not null)`,
        [spaceId],
      )
    : await db.query<{ id: string; token_hash: string }>(
        "select id, token_hash from mcp_keys where status = 'revoked' or revoked_at is not null",
      );
  appendRevocations(
    { stateDir, hookKey },
    rows.rows.map((row) => ({ id: row.id, tokenHash: row.token_hash })),
  );
}

async function deleteSpaceRows(tx: DbClient, spaceId: string): Promise<void> {
  for (const table of SPACE_TABLES) {
    if (!(await tableExists(tx, table))) continue;
    await tx.query(`delete from ${table} where space_id = $1`, [spaceId]);
  }
  if (await tableExists(tx, "admin_audit_log")) {
    await tx.query("delete from admin_audit_log where space_id = $1", [spaceId]);
  }
}

async function reseedSpace(
  notesStore: NotesStore,
  spaceId: string,
  ownerName: string,
  ownerHandle: string | undefined,
  keepOwner: boolean,
): Promise<void> {
  await runWithSpace(spaceId, async () => {
    if (keepOwner) {
      await notesStore.ensureOwnerMember({
        name: ownerName,
        handle: ownerHandle,
        role: "Owner",
      });
    }
    await notesStore.createProject({ name: "Inbox", description: "Default project" });
  });
}

export async function resetBoardSpace(options: {
  db: DbClient;
  notesStore: NotesStore;
  stateDir: string;
  hookKey: string | undefined;
  spaceId: string;
  ownerName: string;
  ownerHandle?: string;
}): Promise<{ backupName: string }> {
  const hookKey = usableHookKey(options.hookKey);
  const backupPath = await writeBackup({
    db: options.db,
    stateDir: options.stateDir,
    backupDir: backupDir(options.stateDir),
    hookKey,
    reason: "pre_reset",
  });
  await denylistRevokedKeys(options.db, options.stateDir, options.hookKey, options.spaceId);
  await cancelDeliveriesForReset(options.notesStore, options.db, options.spaceId);
  await options.db.withTransaction(async (tx) => {
    await deleteSpaceRows(tx, options.spaceId);
  });
  await reseedSpace(
    options.notesStore,
    options.spaceId,
    options.ownerName,
    options.ownerHandle,
    options.spaceId === DEFAULT_SPACE_ID,
  );
  return { backupName: basename(backupPath) };
}

export async function resetWholeBoard(options: {
  db: DbClient;
  notesStore: NotesStore;
  stateDir: string;
  hookKey: string | undefined;
  ownerName: string;
  ownerHandle?: string;
}): Promise<{ backupName: string }> {
  const hookKey = usableHookKey(options.hookKey);
  const backupPath = await writeBackup({
    db: options.db,
    stateDir: options.stateDir,
    backupDir: backupDir(options.stateDir),
    hookKey,
    reason: "pre_reset",
  });
  await denylistRevokedKeys(options.db, options.stateDir, options.hookKey);
  const spaces = await listSpaces(options.db);
  for (const space of spaces) {
    await cancelDeliveriesForReset(options.notesStore, options.db, space.id);
  }
  await options.db.withTransaction(async (tx) => {
    for (const space of spaces) {
      await deleteSpaceRows(tx, space.id);
    }
    if (await tableExists(tx, "mcp_oauth_clients")) {
      await tx.query("delete from mcp_oauth_clients");
    }
    await tx.query("delete from spaces where id <> $1", [DEFAULT_SPACE_ID]);
  });
  await reseedSpace(
    options.notesStore,
    DEFAULT_SPACE_ID,
    options.ownerName,
    options.ownerHandle,
    true,
  );
  return { backupName: basename(backupPath) };
}
