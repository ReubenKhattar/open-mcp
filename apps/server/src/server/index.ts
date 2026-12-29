import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { serve } from "@hono/node-server";
import { resolveStateDir, serverLockPath } from "@open-mcp/core";
import { createOpenMcpApp } from "./app.js";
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
writeFileSync(serverLockPath(stateDir), `${process.pid}\n`);

const instance = await createOpenMcpApp(config);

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
