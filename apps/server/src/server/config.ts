import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface ServerConfig {
  port: number;
  serverName: string;
  appName: string;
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

function loadDotEnvIfPresent(env: NodeJS.ProcessEnv): void {
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(process.cwd(), "../../.env"),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const text = readFileSync(filePath, "utf8");
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        if (!key || env[key] !== undefined) continue;
        let val = line.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        env[key] = val;
      }
    } catch {
      // Ignore unreadable .env files
    }
    break;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  loadDotEnvIfPresent(env);
  const port = Number(env.PORT || 3000) || 3000;
  return {
    port,
    serverName: env.OPEN_MCP_SERVER_NAME?.trim() || "open-mcp",
    appName: env.OPEN_MCP_APP_NAME?.trim() || "Board",
    publicUrl: env.OPEN_MCP_BASE_URL?.trim() || env.OPEN_MCP_PUBLIC_URL?.trim() || undefined,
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
