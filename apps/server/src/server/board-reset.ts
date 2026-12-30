import {
  appendRevocations,
  backupDir,
  usableHookKey,
  writeBackup,
  type DbClient,
} from "@open-mcp/core";
import type { NotesStore } from "@open-mcp/tools-notes";

export const DEFAULT_SPACE_ID = "spc_default";
export const DEFAULT_SPACE_NAME = "Default";

type DeliveryStore = NotesStore & {
  cancelSpaceDeliveries?: (spaceId: string, reason?: string) => Promise<number>;
};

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
  // TODO: call NotesStore.cancelSpaceDeliveries(spaceId) after rebasing onto board-v2/pr7-webhooks.
  await db.query(
    `update webhook_deliveries
        set status = 'dead',
            dead_reason = 'space_reset',
            next_attempt_at = null,
            ok = false
      where status in ('pending', 'retrying')`,
  );
}

async function denylistRevokedKeys(db: DbClient, stateDir: string, hookKey: string | undefined): Promise<void> {
  const rows = await db.query<{ id: string; token_hash: string }>(
    "select id, token_hash from mcp_keys where status = 'revoked' or revoked_at is not null",
  );
  appendRevocations(
    { stateDir, hookKey },
    rows.rows.map((row) => ({ id: row.id, tokenHash: row.token_hash })),
  );
}

async function deleteSpaceRows(tx: DbClient): Promise<void> {
  const tables = [
    "record_links",
    "record_activities",
    "webhook_deliveries",
    "board_change_log",
    "board_notes",
    "group_members",
    "note_hooks",
    "assignment_groups",
    "projects",
    "directory_members",
    "mcp_key_events",
    "mcp_keys",
    "mcp_oauth_tokens",
    "mcp_oauth_codes",
  ];
  for (const table of tables) {
    await tx.query(`delete from ${table}`);
  }
}

export async function resetBoardSpace(options: {
  db: DbClient;
  notesStore: NotesStore;
  stateDir: string;
  hookKey: string | undefined;
  spaceId: string;
  ownerName: string;
  ownerHandle?: string;
}): Promise<{ backupPath: string }> {
  const hookKey = usableHookKey(options.hookKey);
  const backupPath = await writeBackup({
    db: options.db,
    stateDir: options.stateDir,
    backupDir: backupDir(options.stateDir),
    hookKey,
    reason: "pre_reset",
  });
  await denylistRevokedKeys(options.db, options.stateDir, options.hookKey);
  await cancelDeliveriesForReset(options.notesStore, options.db, options.spaceId);
  await options.db.withTransaction(async (tx) => {
    await deleteSpaceRows(tx);
  });
  await options.notesStore.ensureOwnerMember({
    name: options.ownerName,
    handle: options.ownerHandle,
    role: "Owner",
  });
  await options.notesStore.createProject({ name: "Inbox", description: "Default project" });
  return { backupPath };
}
