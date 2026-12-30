import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  prepareDatabase,
  restoreBackup,
  writeBackup,
} from "@open-mcp/core";
import { NOTES_MIGRATIONS } from "@open-mcp/tools-notes";
import { createOpenMcpApp } from "../src/server/app.js";

const HOOK = "unit-test-secret-encryption-key-2026";
const CURRENT = [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS];
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const CASES = [
  {
    name: "pre-notes_0006",
    migrations: [
      ...CORE_MIGRATIONS.filter((migration) => migration.id < "core_0004"),
      ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0006"),
    ],
    rollbackPreV2: true,
  },
  {
    name: "pre-admin-auth",
    migrations: [
      ...CORE_MIGRATIONS.filter((migration) => migration.id < "core_0004"),
      ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0011"),
    ],
    rollbackPreV2: false,
  },
  {
    name: "pre-PR-4",
    migrations: [
      ...CORE_MIGRATIONS.filter((migration) => migration.id < "core_0006"),
      ...NOTES_MIGRATIONS.filter((migration) => migration.id < "notes_0011"),
    ],
    rollbackPreV2: false,
  },
] as const;

async function markers(db: Awaited<ReturnType<typeof createDbClient>>) {
  const tables = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_name = 'board_settings'`,
  );
  if (!tables.rows.length) return { table: false, installKind: "", openAdminDisabled: "" };
  const rows = await db.query<{ key: string; value: string }>(
    "select key, value from board_settings where key in ('install_kind', 'open_admin_disabled')",
  );
  return {
    table: true,
    installKind: rows.rows.find((row) => row.key === "install_kind")?.value ?? "",
    openAdminDisabled: rows.rows.find((row) => row.key === "open_admin_disabled")?.value ?? "",
  };
}

describe("restore keeps install markers", () => {
  for (const fixture of CASES) {
    it(`keeps install_kind and open_admin_disabled after a ${fixture.name} restore`, async () => {
      const stateDir = mkdtempSync(join(tmpdir(), `omcp-markers-${fixture.name}-`));
      tempDirs.push(stateDir);
      const dbDir = join(stateDir, "db");
      const backupDir = join(stateDir, "backups");
      const db = await createDbClient({ pgliteDataDir: dbDir });
      let backupPath = "";
      try {
        await prepareDatabase({
          db,
          migrations: [...fixture.migrations],
          stateDir,
          backupDir,
          hookKey: HOOK,
        });
        await db.query(
          `insert into board_notes (id, title, body, kind, status, tags, project, source, created_at, updated_at)
           values ('marker-note', 'marker fixture', '', 'note', 'open', '', 'Inbox', 'test', now(), now())`,
        );
        backupPath = await writeBackup({
          db,
          stateDir,
          backupDir,
          hookKey: HOOK,
          reason: fixture.name,
        });

        await prepareDatabase({
          db,
          migrations: CURRENT,
          stateDir,
          backupDir,
          hookKey: HOOK,
        });
        await db.query(
          `insert into board_settings (key, value, updated_at) values ('install_kind', 'upgrade', now())
           on conflict (key) do update set value = excluded.value, updated_at = now()`,
        );
        await db.query(
          `insert into board_settings (key, value, updated_at) values ('open_admin_disabled', 'true', now())
           on conflict (key) do update set value = excluded.value, updated_at = now()`,
        );

        await restoreBackup({
          db,
          stateDir,
          backupPath,
          backupDir,
          hookKey: HOOK,
          rollbackPreV2: fixture.rollbackPreV2,
          migrations: CURRENT,
          keepKeysInactive: true,
        });

        const afterRestore = await markers(db);
        expect(afterRestore.table, `${fixture.name} dropped board_settings`).toBe(true);
        expect(afterRestore.installKind, `${fixture.name} install_kind`).toBe("upgrade");
        expect(afterRestore.openAdminDisabled, `${fixture.name} open_admin_disabled`).toBe("true");
      } finally {
        await db.close();
      }

      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const app = await createOpenMcpApp({
        pgliteDataDir: dbDir,
        publicUrl: "http://127.0.0.1:3000",
        adminPassword: "",
        adminToken: "",
        insecureOpenAdmin: true,
        hookSecret: HOOK,
      });
      warn.mockRestore();
      try {
        expect(await app.adminStore.getSetting("install_kind")).toBe("upgrade");
        expect(await app.adminStore.isOpenAdminDisabled()).toBe(true);
        expect(app.openAdminDisabled).toBe(true);
        const keys = await app.app.request("http://127.0.0.1:3000/api/keys");
        expect(keys.status).toBe(403);
        const config = await app.app.request("http://127.0.0.1:3000/api/config");
        expect(await config.json()).toMatchObject({
          insecureOpenAdmin: false,
          openAdminDisabled: true,
          adminLocked: true,
        });
      } finally {
        await app.close();
      }
    });
  }
});
