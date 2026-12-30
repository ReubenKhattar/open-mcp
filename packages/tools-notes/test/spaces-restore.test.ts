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
});
