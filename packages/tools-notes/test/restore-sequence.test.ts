import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiKeyStore,
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  restoreBackup,
  writeBackup,
  type DbClient,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

const HOOK = "unit-test-secret-encryption-key-2026";

async function openBoard(): Promise<{ db: DbClient; stateDir: string; backupDir: string; store: NotesStore }> {
  const stateDir = mkdtempSync(join(tmpdir(), "omcp-seq-"));
  const db = await createDbClient({ pgliteDataDir: join(stateDir, "db") });
  await prepareDatabase({
    db,
    migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
    stateDir,
    backupDir: join(stateDir, "backups"),
    hookKey: HOOK,
  });
  const store = new NotesStore(db, { hookSecret: HOOK, defaultProject: "Inbox" });
  return { db, stateDir, backupDir: join(stateDir, "backups"), store };
}

describe("restore sequence reset", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  it("lets a fresh install create records after restore", async () => {
    const source = await openBoard();
    opened.push(source.db);
    const note = await source.store.createNote({ title: "Restored card", body: "before backup" });
    await source.store.addComment(note.id, "original comment");
    const keys = new ApiKeyStore(source.db, { stateDir: source.stateDir, hookKey: HOOK });
    await keys.createKey({ label: "before-restore" });
    const file = await writeBackup({
      db: source.db,
      stateDir: source.stateDir,
      backupDir: source.backupDir,
      hookKey: HOOK,
      reason: "manual",
    });

    const fresh = await openBoard();
    opened.push(fresh.db);
    await restoreBackup({
      db: fresh.db,
      stateDir: fresh.stateDir,
      backupPath: file,
      backupDir: fresh.backupDir,
      hookKey: HOOK,
      keepKeysInactive: true,
    });

    const created = await fresh.store.createNote({ title: "After restore", body: "new row" });
    expect(created.title).toBe("After restore");
    const commented = await fresh.store.addComment(created.id, "post-restore comment");
    expect(commented.id).toBe(created.id);
    const freshKeys = new ApiKeyStore(fresh.db, { stateDir: fresh.stateDir, hookKey: HOOK });
    const minted = await freshKeys.createKey({ label: "after-restore" });
    expect(minted.key.label).toBe("after-restore");
    const seq = await fresh.db.query<{ seq: string | number }>("select max(seq) as seq from board_change_log");
    expect(Number(seq.rows[0]?.seq ?? 0)).toBeGreaterThan(1);
  });
});
