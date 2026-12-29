import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function resolveStateDir(options: {
  databaseUrl?: string;
  pgliteDataDir?: string;
  stateDir?: string;
} = {}): string {
  const explicit = options.stateDir?.trim() || process.env.OPEN_MCP_STATE_DIR?.trim();
  if (explicit) return resolve(explicit);
  if (options.databaseUrl?.trim() || process.env.DATABASE_URL?.trim()) {
    if (existsSync("/.dockerenv")) return "/data/open-mcp";
    return resolve(".open-mcp-state");
  }
  const dataDir = options.pgliteDataDir?.trim() || process.env.PGLITE_DATA_DIR?.trim() || ".open-mcp-data";
  if (dataDir === "memory://") return resolve(".open-mcp-data");
  return resolve(dataDir);
}

export function backupDir(stateDir: string): string {
  const explicit = process.env.OPEN_MCP_BACKUP_DIR?.trim();
  return explicit ? resolve(explicit) : resolve(stateDir, "backups");
}
