import { describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, runMigrations, sha256Hex } from "@open-mcp/core";

describe("existing key migration defaults", () => {
  it("migrates existing keys to write, all projects, all labels, and the default Space", async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    const before = CORE_MIGRATIONS.filter((migration) => migration.id !== "core_0006_key_scopes");
    await runMigrations(db, before);
    await db.query(
      `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
       values ('legacy-key', 'legacy', '', $1, 'omcp_legacy', 'active', 'test')`,
      [sha256Hex("omcp_legacy_scope_token")],
    );

    const scopeMigration = CORE_MIGRATIONS.find((migration) => migration.id === "core_0006_key_scopes");
    expect(scopeMigration).toBeTruthy();
    await runMigrations(db, [scopeMigration!]);

    const row = await db.query<{
      access: string;
      project_ids: string;
      label_names: string;
      restriction_mode: string;
      space_id: string;
    }>("select access, project_ids, label_names, restriction_mode, space_id from mcp_keys where id = 'legacy-key'");

    expect(row.rows[0]).toMatchObject({
      access: "write",
      project_ids: "[]",
      label_names: "[]",
      restriction_mode: "open",
      space_id: "spc_default",
    });
    await db.close();
  });

  it("defines a down step that drops the key-scope columns and audit log", () => {
    const scopeMigration = CORE_MIGRATIONS.find((migration) => migration.id === "core_0006_key_scopes");
    expect(scopeMigration?.down).toMatch(/admin_audit_log/);
    expect(scopeMigration?.down).toMatch(/access/);
    expect(scopeMigration?.down).toMatch(/project_ids/);
    expect(scopeMigration?.down).toMatch(/label_names/);
    expect(scopeMigration?.down).toMatch(/restriction_mode/);
  });
});
