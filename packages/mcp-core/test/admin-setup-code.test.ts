import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AdminStore,
  CORE_MIGRATIONS,
  createDbClient,
  runMigrations,
  type DbClient,
} from "../src/index.js";

describe("setup-code single-use consumption", () => {
  let db: DbClient;
  let store: AdminStore;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, CORE_MIGRATIONS);
    store = new AdminStore(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("rejects a second submit of the same setup code", async () => {
    const created = await store.createSetupCode();
    const first = await store.consumeSetupCode(created.code);
    expect(first?.grantToken).toBeTruthy();
    const second = await store.consumeSetupCode(created.code);
    expect(second).toBeNull();
  });

  it("lets only one concurrent consumeSetupCode succeed for the same code", async () => {
    const created = await store.createSetupCode();
    const results = await Promise.all([
      store.consumeSetupCode(created.code),
      store.consumeSetupCode(created.code),
      store.consumeSetupCode(created.code),
    ]);
    const grants = results.filter((row) => row?.grantToken);
    expect(grants).toHaveLength(1);
  });

  it("rejects a used setup code after the password save consumes the grant", async () => {
    const created = await store.createSetupCode();
    const grant = await store.consumeSetupCode(created.code);
    expect(grant?.grantToken).toBeTruthy();
    await store.saveFirstPassword({
      password: "twelve-chars!",
      grantToken: grant!.grantToken,
    });
    expect(await store.consumeSetupCode(created.code)).toBeNull();
    await expect(store.saveFirstPassword({
      password: "another-password!",
      grantToken: grant!.grantToken,
    })).rejects.toThrow(/already set|missing, used, or expired/);
  });

  it("rejects an expired setup code", async () => {
    const created = await store.createSetupCode();
    await db.query("update admin_setup_codes set expires_at = now() - interval '1 minute'");
    expect(await store.consumeSetupCode(created.code)).toBeNull();
  });

  it("leaves the setup code unused after a failed password save and consumes it only after success", async () => {
    await db.query("delete from admin_password");
    await db.query("delete from admin_sessions");
    await db.query("delete from admin_setup_grants");
    await db.query("delete from admin_setup_codes");
    const created = await store.createSetupCode();
    const grant = await store.consumeSetupCode(created.code);
    expect(grant?.grantToken).toBeTruthy();
    await expect(store.saveFirstPassword({
      password: "twelve-chars!",
      grantToken: "not-the-grant",
    })).rejects.toThrow(/missing, used, or expired/);
    const unused = await db.query<{ consumed_at: unknown }>("select consumed_at from admin_setup_codes");
    expect(unused.rows.every((row) => row.consumed_at == null)).toBe(true);
    expect(await store.findValidGrant(grant!.grantToken)).toBeTruthy();
    await store.saveFirstPassword({
      password: "twelve-chars!",
      grantToken: grant!.grantToken,
    });
    const used = await db.query<{ consumed_at: unknown }>("select consumed_at from admin_setup_codes");
    expect(used.rows.some((row) => row.consumed_at != null)).toBe(true);
  });

  it("stores the setup code hashed rather than in plaintext", async () => {
    const created = await store.createSetupCode();
    const rows = await db.query<{ code_hash: string }>("select code_hash from admin_setup_codes");
    expect(rows.rows.some((row) => row.code_hash === created.code)).toBe(false);
    expect(rows.rows.every((row) => /^[a-f0-9]{64}$/.test(row.code_hash))).toBe(true);
  });
});
