import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

describe("member removal unassign", () => {
  let db: DbClient;
  let store: NotesStore;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      startQueueWorker: false,
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("does not unassign a surviving member who shares a display name", async () => {
    const first = await store.createMember({ name: "Alex", handle: "alex-one", kind: "user" });
    const second = await store.createMember({ name: "Alex", handle: "alex-two", kind: "user" });
    const kept = await store.createNote({
      title: "Kept",
      body: "still assigned",
      assignedToId: second.id,
    });
    await db.query("update board_notes set assigned_to_id = null, claimed_by = $2 where id = $1", [kept.id, second.name]);
    await store.deleteMember(first.id, { revokeKeys: false, expectedVersion: first.version });
    const note = await store.getNoteById(kept.id);
    expect(note?.claimedBy).toBe("Alex");
  });
});
