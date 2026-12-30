import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AdminStore,
  CORE_MIGRATIONS,
  createDbClient,
  hashAdminPassword,
  parseAdminPasswordHash,
  runMigrations,
  verifyAdminPassword,
  type DbClient,
} from "../src/index.js";

describe("admin password hash and setup code", () => {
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

  it("stores an Argon2id hash with the planned parameters", async () => {
    const encoded = await hashAdminPassword("twelve-chars!");
    const parsed = parseAdminPasswordHash(encoded);
    expect(parsed).toMatchObject({
      algorithm: "argon2id",
      memoryKiB: 19456,
      iterations: 2,
      parallelism: 1,
    });
    expect(await verifyAdminPassword("twelve-chars!", encoded)).toBe(true);
    expect(await verifyAdminPassword("wrong-password", encoded)).toBe(false);
  });

  it("consumes a setup-code grant and the code in one password save", async () => {
    const created = await store.createSetupCode();
    const grant = await store.consumeSetupCode(created.code);
    expect(grant?.grantToken).toBeTruthy();
    const saved = await store.saveFirstPassword({
      password: "twelve-chars!",
      grantToken: grant!.grantToken,
    });
    expect(saved.sessionToken).toBeTruthy();
    expect(await store.hasUiPassword()).toBe(true);
    expect(await store.isOpenAdminDisabled()).toBe(true);
    await expect(store.saveFirstPassword({
      password: "another-password",
      grantToken: grant!.grantToken,
    })).rejects.toThrow(/already set|missing, used, or expired/);
  });

  it("does not re-enable open admin during recovery", async () => {
    await store.recover();
    expect(await store.hasUiPassword()).toBe(false);
    expect(await store.isOpenAdminDisabled()).toBe(true);
    expect(await store.listSessions()).toEqual([]);
  });
});
