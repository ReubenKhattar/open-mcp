import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadServerEnvFiles, resolvePgliteDataDir } from "@open-mcp/core";

export const DEFAULT_BIND_HOST = "127.0.0.1";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface ServerConfig {
  port: number;
  host: string;
  serverName: string;
  appName: string;
  publicUrl?: string;
  databaseUrl?: string;
  pgliteDataDir: string;
  staticToken?: string;
  mcpTokenSpace?: string;
  hookSecret?: string;
  globalWebhookUrl?: string;
  adminPassword?: string;
  adminToken?: string;
  insecureOpenAdmin: boolean;
  trustProxy: boolean;
  adminLoginMaxFailures: number;
  adminLoginGlobalMaxFailures: number;
  adminLoginWindowMs: number;
  defaultProject: string;
  allowQueryToken: boolean;
  allowLanHttp: boolean;
  revokeGrandfatheredLanHttp: boolean;
  allowedHosts?: string;
  adminSessionTtlMs: number;
}

export function envFlagEnabled(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function positiveEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function insecureOpenAdminWarning(): string {
  return [
    "[open-mcp] WARNING: OPEN_MCP_INSECURE_OPEN_ADMIN is enabled.",
    "[open-mcp] The Board UI and admin API are open to anyone who can reach this port.",
    "[open-mcp] Docker, host.docker.internal, and reverse proxies such as Tailscale Serve can reach a loopback bind.",
    "[open-mcp] Set ADMIN_PASSWORD or ADMIN_TOKEN and unset OPEN_MCP_INSECURE_OPEN_ADMIN.",
  ].join("\n");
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

export function normalizeBindHost(host: string | undefined): string {
  const trimmed = host?.trim() || DEFAULT_BIND_HOST;
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1) || DEFAULT_BIND_HOST;
  }
  return trimmed;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(normalizeBindHost(host).toLowerCase());
}

export function formatListenUrl(host: string, port: number): string {
  const normalized = normalizeBindHost(host);
  const displayHost = normalized.includes(":") ? `[${normalized}]` : normalized;
  return `http://${displayHost}:${port}`;
}

export function listenLogLines(input: {
  host: string;
  port: number;
  serverName: string;
  driver: string;
  toolCount: number;
}): string[] {
  const url = formatListenUrl(input.host, input.port);
  return [
    `[open-mcp] "${input.serverName}" listening on ${url}`,
    `[open-mcp] MCP endpoint: ${url}/mcp (db: ${input.driver}, tools: ${input.toolCount})`,
  ];
}

export function assertSafeBind(config: Pick<ServerConfig, "host" | "adminPassword" | "adminToken"> & {
  hasUiPassword?: boolean;
  insecureOpenAdmin?: boolean;
  openAdminDisabled?: boolean;
}): void {
  if (isLoopbackHost(config.host)) return;
  if (config.adminPassword?.trim() || config.adminToken?.trim() || config.hasUiPassword) return;
  if (config.insecureOpenAdmin && !config.openAdminDisabled && !config.hasUiPassword && !config.adminPassword?.trim()) {
    return;
  }
  throw new Error(
    `Refusing to bind ${normalizeBindHost(config.host)} without ADMIN_PASSWORD. ` +
      `Set ADMIN_PASSWORD (or ADMIN_TOKEN) or a UI admin password before exposing the server on a non-loopback address, ` +
      `or leave HOST unset / HOST=127.0.0.1 for local-only access.`,
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  loadDotEnvIfPresent(env);
  loadServerEnvFiles(env);
  const port = Number(env.PORT || 3000) || 3000;
  return {
    port,
    host: normalizeBindHost(env.HOST),
    serverName: env.OPEN_MCP_SERVER_NAME?.trim() || "open-mcp",
    appName: env.OPEN_MCP_APP_NAME?.trim() || "Board",
    publicUrl: env.OPEN_MCP_BASE_URL?.trim() || env.OPEN_MCP_PUBLIC_URL?.trim() || env.PUBLIC_URL?.trim() || undefined,
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    pgliteDataDir: resolvePgliteDataDir(env),
    staticToken: env.MCP_TOKEN?.trim() || undefined,
    mcpTokenSpace: env.OPEN_MCP_MCP_TOKEN_SPACE?.trim() || undefined,
    hookSecret: env.OPEN_MCP_HOOK_KEY?.trim() || env.NOTE_HOOK_KEY?.trim() || undefined,
    globalWebhookUrl: env.OPEN_MCP_WEBHOOK_URL?.trim() || undefined,
    adminPassword: env.ADMIN_PASSWORD?.trim() || undefined,
    adminToken: env.ADMIN_TOKEN?.trim() || undefined,
    insecureOpenAdmin: envFlagEnabled(env.OPEN_MCP_INSECURE_OPEN_ADMIN),
    trustProxy: envFlagEnabled(env.OPEN_MCP_TRUST_PROXY),
    adminLoginMaxFailures: positiveEnv(env.OPEN_MCP_ADMIN_LOGIN_MAX_FAILURES, 10),
    adminLoginGlobalMaxFailures: positiveEnv(env.OPEN_MCP_ADMIN_LOGIN_GLOBAL_MAX_FAILURES, 30),
    adminLoginWindowMs: positiveEnv(env.OPEN_MCP_ADMIN_LOGIN_WINDOW_MS, 60_000),
    defaultProject: env.DEFAULT_PROJECT?.trim() || "Inbox",
    allowQueryToken: env.ALLOW_QUERY_TOKEN === "true",
    allowLanHttp: envFlagEnabled(env.OPEN_MCP_ALLOW_LAN_HTTP),
    revokeGrandfatheredLanHttp: envFlagEnabled(env.OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP),
    allowedHosts: env.OPEN_MCP_ALLOWED_HOSTS?.trim() || undefined,
    adminSessionTtlMs: positiveEnv(env.OPEN_MCP_ADMIN_SESSION_TTL_MS, 14 * 24 * 60 * 60 * 1000),
  };
}
