import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { serve } from "@hono/node-server";
import { resolveStateDir, serverLockPath } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "./app.js";
import { assertSafeBind, listenLogLines, loadConfig } from "./config.js";

const config = loadConfig();
try {
  assertSafeBind(config);
} catch (err) {
  console.error(`[open-mcp] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const stateDir = resolveStateDir({ databaseUrl: config.databaseUrl, pgliteDataDir: config.pgliteDataDir });
mkdirSync(stateDir, { recursive: true });

let instance: OpenMcpAppInstance;
try {
  instance = await createOpenMcpApp(config);
} catch (err) {
  const message = err instanceof Error ? err.stack ?? err.message : JSON.stringify(err);
  console.error(`[open-mcp] Failed to start: ${message}`);
  process.exit(1);
}

// Write the lock after PGlite opens. A lock file in a fresh data directory
// makes the embedded database abort before it can initialize.
writeFileSync(serverLockPath(stateDir), `${process.pid}\n`);

const server = serve(
  {
    fetch: instance.app.fetch,
    port: config.port,
    hostname: config.host,
  },
  (info) => {
    const boundHost = info.address || config.host;
    for (const line of listenLogLines({
      host: boundHost,
      port: info.port,
      serverName: config.serverName,
      driver: instance.db.driver,
      toolCount: instance.registry.listDescriptors().length,
    })) {
      console.log(line);
    }
  },
);

const shutdown = async () => {
  server.close();
  await instance.close();
  try {
    unlinkSync(serverLockPath(stateDir));
  } catch {
    // Lock cleanup is best effort.
  }
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
