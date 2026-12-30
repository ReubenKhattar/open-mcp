import { afterEach, describe, expect, it } from "vitest";
import type { DbClient } from "@open-mcp/core";
import { NotesStore } from "../src/index.js";
import { migrateCurrent, openMemoryDb } from "./spaces-fixture.js";

describe("labels table version column", () => {
  const opened: DbClient[] = [];

  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function db(): Promise<DbClient> {
    const client = await openMemoryDb();
    opened.push(client);
    await migrateCurrent(client);
    return client;
  }

  it("creates labels.version so PR 5 conflict checks can cover labels", async () => {
    const client = await db();
    const columns = await client.query<{ column_name: string; data_type: string; column_default: string | null }>(
      `select column_name, data_type, column_default
         from information_schema.columns
        where table_name = 'labels' and column_name = 'version'`,
    );
    expect(columns.rows).toHaveLength(1);
    expect(columns.rows[0]?.data_type).toMatch(/integer|int/i);
    expect(String(columns.rows[0]?.column_default ?? "")).toMatch(/1/);

    const store = new NotesStore(client);
    const created = await store.createLabel("Alpha");
    expect(created.version).toBe(1);

    const row = await client.query<{ version: number }>(
      "select version from labels where id = $1",
      [created.id],
    );
    expect(Number(row.rows[0]?.version)).toBe(1);

    await store.renameLabel("alpha", "priority", 1);
    const renamed = await client.query<{ name: string; version: number }>(
      "select name, version from labels where id = $1",
      [created.id],
    );
    expect(renamed.rows[0]?.name).toBe("priority");
    expect(Number(renamed.rows[0]?.version)).toBe(2);
  });

  it("adds labels.version when an older labels table is missing that column", async () => {
    const client = await openMemoryDb();
    opened.push(client);
    await migrateCurrent(client);
    await client.exec("alter table labels drop column version");
    await client.query("delete from open_mcp_migrations where id = $1", ["notes_0011_labels"]);
    await migrateCurrent(client);

    const columns = await client.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_name = 'labels' and column_name = 'version'`,
    );
    expect(columns.rows).toHaveLength(1);
  });
});
