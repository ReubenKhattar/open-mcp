import { describe, expect, it } from "vitest";
import { ApiKeyStore, CORE_MIGRATIONS, createDbClient, runMigrations, type DbClient } from "@open-mcp/core";

function withQueryError(db: DbClient, error: Error & { code?: string }): DbClient {
  return {
    driver: db.driver,
    exec: (sql) => db.exec(sql),
    withTransaction: (fn) => db.withTransaction(fn),
    close: () => db.close(),
    query: async () => {
      throw error;
    },
  };
}

describe("key store Space fallback", () => {
  it("retries without the Space filter only when space_id is missing", async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, CORE_MIGRATIONS);
    const store = new ApiKeyStore(db);
    const created = await store.createKey({ label: "fallback-key" });

    await store.logEvent({
      keyId: created.key.id,
      keyLabel: created.key.label,
      kind: "tool_call",
      tool: "list_notes",
      ok: true,
    });
    const events = await store.listEvents({ keyId: created.key.id });
    expect(events.some((event) => event.tool === "list_notes")).toBe(true);
    await db.close();
  });

  it("rethrows errors that are not a missing space_id column", async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, CORE_MIGRATIONS);
    const unique = Object.assign(new Error('duplicate key value violates unique constraint "mcp_key_events_space_id"'), {
      code: "23505",
    });
    const store = new ApiKeyStore(withQueryError(db, unique));
    await expect(store.logEvent({ keyId: "key-1", kind: "tool_call" })).rejects.toMatchObject({ code: "23505" });
    await expect(store.listEvents({ keyId: "key-1" })).rejects.toMatchObject({ code: "23505" });
    await expect(store.listEvents()).rejects.toMatchObject({ code: "23505" });

    const wrongColumn = Object.assign(new Error('column "label" does not exist'), { code: "42703" });
    const columnStore = new ApiKeyStore(withQueryError(db, wrongColumn));
    await expect(columnStore.logEvent({ keyId: "key-1", kind: "tool_call" })).rejects.toMatchObject({ code: "42703" });
    await db.close();
  });
});
