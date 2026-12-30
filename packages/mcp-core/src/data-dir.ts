import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PGLITE_DATA_DIR = ".open-mcp-data";
const DEFAULT_STATE_DIR = ".open-mcp-state";

export function repoRootDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

/** Directory `pnpm start` uses as cwd. Relative data-dir overrides resolve against this path. */
export function serverRuntimeDir(): string {
  return resolve(repoRootDir(), "apps/server");
}

export function resolveAgainstServerRuntime(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return resolve(serverRuntimeDir(), DEFAULT_PGLITE_DATA_DIR);
  if (trimmed === "memory://") return "memory://";
  return isAbsolute(trimmed) ? trimmed : resolve(serverRuntimeDir(), trimmed);
}

export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Load the same `.env` files the server loads when started with `pnpm start`
 * (cwd `apps/server`: `apps/server/.env`, otherwise the repo-root `.env`).
 * Process environment values win over the file.
 */
export function loadServerEnvFiles(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const candidates = [
    resolve(serverRuntimeDir(), ".env"),
    resolve(repoRootDir(), ".env"),
  ];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const fileEnv = readEnvFile(filePath);
    for (const [key, value] of Object.entries(fileEnv)) {
      if (env[key] === undefined) env[key] = value;
    }
    break;
  }
  return env;
}

export function resolvePgliteDataDir(
  env: NodeJS.ProcessEnv = process.env,
  override?: string,
): string {
  const raw = override?.trim() || env.PGLITE_DATA_DIR?.trim() || DEFAULT_PGLITE_DATA_DIR;
  return resolveAgainstServerRuntime(raw);
}

export function resolveConfiguredStateDir(options: {
  databaseUrl?: string;
  pgliteDataDir?: string;
  stateDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const env = options.env ?? process.env;
  const explicit = options.stateDir?.trim() || env.OPEN_MCP_STATE_DIR?.trim();
  if (explicit) return resolveAgainstServerRuntime(explicit);
  if (options.databaseUrl?.trim() || env.DATABASE_URL?.trim()) {
    if (existsSync("/.dockerenv")) return "/data/open-mcp";
    return resolveAgainstServerRuntime(DEFAULT_STATE_DIR);
  }
  const dataDir = resolvePgliteDataDir(env, options.pgliteDataDir);
  if (dataDir === "memory://") return resolveAgainstServerRuntime(DEFAULT_PGLITE_DATA_DIR);
  return dataDir;
}
