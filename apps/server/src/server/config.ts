export interface ServerConfig {
  port: number;
  serverName: string;
  publicUrl?: string;
  databaseUrl?: string;
  pgliteDataDir: string;
  staticToken?: string;
  hookSecret?: string;
  globalWebhookUrl?: string;
  adminPassword?: string;
  adminToken?: string;
  defaultProject: string;
  allowQueryToken: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.PORT || 3000) || 3000;
  return {
    port,
    serverName: env.OPEN_MCP_SERVER_NAME?.trim() || "open-mcp",
    publicUrl: env.OPEN_MCP_PUBLIC_URL?.trim() || undefined,
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    pgliteDataDir: env.PGLITE_DATA_DIR?.trim() || ".open-mcp-data",
    staticToken: env.MCP_TOKEN?.trim() || undefined,
    hookSecret: env.OPEN_MCP_HOOK_KEY?.trim() || env.NOTE_HOOK_KEY?.trim() || undefined,
    globalWebhookUrl: env.OPEN_MCP_WEBHOOK_URL?.trim() || undefined,
    adminPassword: env.ADMIN_PASSWORD?.trim() || undefined,
    adminToken: env.ADMIN_TOKEN?.trim() || undefined,
    defaultProject: env.DEFAULT_PROJECT?.trim() || "Inbox",
    allowQueryToken: env.ALLOW_QUERY_TOKEN === "true",
  };
}
