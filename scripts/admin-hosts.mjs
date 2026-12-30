#!/usr/bin/env node
import { openAdminCliDb } from "./admin-cli.mjs";

const reset = process.argv.includes("--reset");

if (!reset) {
  console.error("Usage: pnpm run admin:hosts -- --reset");
  console.error("Clears persisted allowed hosts and the saved Public URL so a scheme lockout can be recovered.");
  console.error("Stop the server first. OPEN_MCP_ALLOWED_HOSTS and OPEN_MCP_BASE_URL still apply after restart.");
  process.exit(1);
}

try {
  const { db, store } = await openAdminCliDb();
  try {
    await store.clearAllowedHosts();
    await store.recordAudit({
      actorType: "admin_token",
      actorLabel: "admin-hosts",
      action: "allowed_host_reset",
      entityType: "allowed_host",
      summary: "Cleared persisted allowed hosts.",
    });
    console.log("Cleared persisted allowed hosts and the saved Public URL.");
    console.log("Restart the server. Loopback hosts stay allowed. Re-register the Public URL or tailnet host after recovery.");
  } finally {
    await db.close();
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
