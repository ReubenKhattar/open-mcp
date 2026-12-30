#!/usr/bin/env node
import { openAdminCliDb } from "./admin-cli.mjs";

try {
  const { db, store } = await openAdminCliDb();
  try {
    await store.recover();
    console.log("Admin recovery complete. The UI password hash is cleared and every session is signed out.");
    console.log("ADMIN_PASSWORD was not changed. Open admin stays disabled.");
    if (!process.env.ADMIN_PASSWORD) {
      console.log("If ADMIN_PASSWORD is unset, the Board stays locked until a password is set from a local request or with a new setup code.");
    }
  } finally {
    await db.close();
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
