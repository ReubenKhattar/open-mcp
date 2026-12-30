import { resolve } from "node:path";
import { resolveAgainstServerRuntime, resolveConfiguredStateDir } from "./data-dir.js";

export function resolveStateDir(options: {
  databaseUrl?: string;
  pgliteDataDir?: string;
  stateDir?: string;
} = {}): string {
  return resolveConfiguredStateDir(options);
}

export function backupDir(stateDir: string): string {
  const explicit = process.env.OPEN_MCP_BACKUP_DIR?.trim();
  return explicit ? resolveAgainstServerRuntime(explicit) : resolve(stateDir, "backups");
}
