import { serve } from "@hono/node-server";
import { createOpenMcpApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const instance = await createOpenMcpApp(config);

const server = serve(
  {
    fetch: instance.app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(`[open-mcp] "${config.serverName}" listening on http://localhost:${info.port}`);
    console.log(`[open-mcp] MCP endpoint: http://localhost:${info.port}/mcp (db: ${instance.db.driver}, tools: ${instance.registry.listDescriptors().length})`);
  },
);

const shutdown = async () => {
  server.close();
  await instance.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
