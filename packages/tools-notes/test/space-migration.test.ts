import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";
import { NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

describe("Space schema migration", () => {
  let db: DbClient;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
  });

  afterAll(async () => {
    await db.close();
  });

  it("backfills existing rows into the default Space", async () => {
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS.slice(0, 8)]);
    await db.query(
      `insert into board_notes (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by)
       values ('legacy-space', 'Legacy card', 'Keep me', 'Inbox', 'Notes', 'legacy', '', 'note', '', '', 'normal', '')`,
    );
    await db.query(
      `insert into directory_members (id, name, handle, kind, role)
       values ('legacy-member', 'Owner', 'owner', 'user', 'Owner')`,
    );
    await db.query(
      `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
       values ('legacy-key', 'legacy', '', 'hash', 'omcp_leg', 'active', 'test')`,
    );
    await db.query(
      `insert into mcp_oauth_tokens (token_hash, user_id, client_id, expires_at)
       values ('oauth-hash', 'workspace-user', 'client', now() + interval '1 day')`,
    );
    await db.query(
      `insert into mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
       values ('code-hash', 'client', 'workspace-user', 'http://127.0.0.1/cb', 'challenge-challenge-challenge-12', now() + interval '5 minutes')`,
    );

    await runMigrations(db, NOTES_MIGRATIONS);

    const space = await db.query<{ id: string; name: string; slug: string }>(
      "select id, name, slug from spaces where id = 'spc_default'",
    );
    expect(space.rows[0]).toEqual({ id: "spc_default", name: "Default", slug: "default" });

    const note = await db.query<{ space_id: string }>("select space_id from board_notes where id = 'legacy-space'");
    const member = await db.query<{ space_id: string }>("select space_id from directory_members where id = 'legacy-member'");
    const key = await db.query<{ space_id: string }>("select space_id from mcp_keys where id = 'legacy-key'");
    const token = await db.query<{ space_id: string }>("select space_id from mcp_oauth_tokens where token_hash = 'oauth-hash'");
    const code = await db.query<{ space_id: string }>("select space_id from mcp_oauth_codes where code_hash = 'code-hash'");
    expect(note.rows[0]?.space_id).toBe("spc_default");
    expect(member.rows[0]?.space_id).toBe("spc_default");
    expect(key.rows[0]?.space_id).toBe("spc_default");
    expect(token.rows[0]?.space_id).toBe("spc_default");
    expect(code.rows[0]?.space_id).toBe("spc_default");

    const store = new NotesStore(db, { hookSecret: "unit-test-secret-encryption-key-2026", startQueueWorker: false });
    const loaded = await store.getNoteById("legacy-space");
    expect(loaded?.title).toBe("Legacy card");
    await store.close();
  });
});
