import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, runMigrations, type DbClient } from "../src/index.js";

describe("pglite transactions", () => {
  let db: DbClient;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: mkdtempSync(join(tmpdir(), "omcp-tx-")) });
    await runMigrations(db, [{ id: "tx_0001", sql: "create table tx_items (id text primary key, value text not null)" }]);
  }, 30_000);

  afterAll(async () => {
    await db.close();
  });

  it("reuses the outer transaction for a nested call", async () => {
    await db.withTransaction(async (tx) => {
      await tx.query("insert into tx_items (id, value) values ($1, $2)", ["a", "one"]);
      await tx.withTransaction(async (nested) => {
        await nested.query("insert into tx_items (id, value) values ($1, $2)", ["b", "two"]);
      });
    });
    const rows = await db.query<{ id: string }>("select id from tx_items order by id");
    expect(rows.rows.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("opens a fresh data directory that still has a leftover server.lock", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-lock-"));
    writeFileSync(join(dataDir, "server.lock"), "1\n");
    const locked = await createDbClient({ pgliteDataDir: dataDir });
    await locked.query("select 1 as ok");
    await locked.close();
  });

  it("keeps a concurrent write out of an open transaction", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const txPromise = db.withTransaction(async (tx) => {
      await tx.query("insert into tx_items (id, value) values ($1, $2)", ["c", "tx"]);
      await gate;
      throw new Error("rollback");
    });
    const outside = db.query("insert into tx_items (id, value) values ($1, $2)", ["d", "outside"]);
    release();
    await expect(txPromise).rejects.toThrow("rollback");
    await outside;
    const rows = await db.query<{ id: string }>("select id from tx_items where id in ('c', 'd') order by id");
    expect(rows.rows.map((row) => row.id)).toEqual(["d"]);
  });
});
