#!/usr/bin/env node
import { openAdminCliDb } from "./admin-cli.mjs";

try {
  const { db } = await openAdminCliDb();
  try {
    const kindRow = await db.query("select value from board_settings where key = 'install_kind' limit 1");
    const installKind = kindRow.rows[0]?.value === "fresh" ? "fresh" : "upgrade";
    const next = {
      status: "in_progress",
      step: "password",
      memberId: null,
      keyId: null,
      updatedAt: new Date().toISOString(),
    };
    await db.query(
      `insert into board_settings (key, value, updated_at) values ('first_run', $1, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify(next)],
    );
    console.log("First run reset to step one.");
    console.log("Records, Spaces, members, admin credentials, API keys, webhooks, backups, and the Public URL were not changed.");
    console.log(`install_kind remains ${installKind}.`);
    console.log("Restart the server and open the Board (sign in first if admin auth is on). The first-run screen opens.");
    console.log("If an admin password already exists, the password step is skipped and the existing owner is prefilled.");
    console.log("Saving that step updates the existing owner. It does not create a second admin or change the password.");
  } finally {
    await db.close();
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
