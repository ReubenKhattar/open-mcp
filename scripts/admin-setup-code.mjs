#!/usr/bin/env node
import { openAdminCliDb } from "./admin-cli.mjs";

try {
  const { db, store } = await openAdminCliDb();
  try {
    if (await store.hasUiPassword()) {
      console.error("An admin password is already set. Use login, or run pnpm run admin:recover first.");
      process.exit(1);
    }
    const created = await store.createSetupCode();
    console.log(created.code);
    console.error(`Setup code expires at ${created.expiresAt.toISOString()}. It is single-use.`);
  } finally {
    await db.close();
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
