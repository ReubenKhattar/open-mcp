import { AsyncLocalStorage } from "node:async_hooks";
import type { DbClient } from "./db.js";

export const DEFAULT_SPACE_ID = "spc_default";
export const DEFAULT_SPACE_NAME = "Default";
export const DEFAULT_SPACE_SLUG = "default";
export const SPACE_HEADER = "X-Open-MCP-Space";
export const AUDIT_BOARD_SCOPE = "board";

export interface SpaceRecord {
  id: string;
  name: string;
  slug: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

type SpaceRow = {
  id: string;
  name: string;
  slug: string;
  version?: number | string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const ALL_SPACES = "*";
const spaceStorage = new AsyncLocalStorage<string>();

function iso(value: string | Date | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toSpace(row: SpaceRow): SpaceRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    version: Number(row.version ?? 1) || 1,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function currentSpaceId(): string {
  const stored = spaceStorage.getStore();
  if (!stored || stored === ALL_SPACES) return DEFAULT_SPACE_ID;
  return stored;
}

export function spaceFilterId(): string | null {
  const stored = spaceStorage.getStore();
  if (stored === ALL_SPACES) return null;
  return stored ?? DEFAULT_SPACE_ID;
}

export function runWithSpace<T>(spaceId: string, fn: () => T): T {
  return spaceStorage.run(spaceId.trim() || DEFAULT_SPACE_ID, fn);
}

export function runAcrossSpaces<T>(fn: () => T): T {
  return spaceStorage.run(ALL_SPACES, fn);
}

export function mcpTokenSpaceId(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPEN_MCP_MCP_TOKEN_SPACE?.trim() || DEFAULT_SPACE_ID;
}

export async function spacesTableReady(db: DbClient): Promise<boolean> {
  try {
    await db.query("select id from spaces limit 1");
    return true;
  } catch {
    return false;
  }
}

export async function listSpaces(db: DbClient): Promise<SpaceRecord[]> {
  if (!(await spacesTableReady(db))) {
    return [
      {
        id: DEFAULT_SPACE_ID,
        name: DEFAULT_SPACE_NAME,
        slug: DEFAULT_SPACE_SLUG,
        version: 1,
        createdAt: "",
        updatedAt: "",
      },
    ];
  }
  const res = await db.query<SpaceRow>(
    "select id, name, slug, version, created_at, updated_at from spaces order by lower(name) asc",
  );
  return res.rows.map(toSpace);
}

type SpaceLookupCache = {
  ready?: Promise<boolean>;
  refs: Map<string, Promise<SpaceRecord | null>>;
};

const spaceLookupStorage = new AsyncLocalStorage<SpaceLookupCache>();

export function runWithSpaceLookupCache<T>(fn: () => T): T {
  return spaceLookupStorage.run({ refs: new Map() }, fn);
}

export async function resolveSpaceRef(db: DbClient, raw: string | null | undefined): Promise<SpaceRecord | null> {
  const value = (raw ?? "").trim();
  if (!value || value === AUDIT_BOARD_SCOPE) return null;
  const cache = spaceLookupStorage.getStore();
  const ready = cache?.ready ?? spacesTableReady(db);
  if (cache && !cache.ready) cache.ready = ready;
  if (!(await ready)) {
    if (value === DEFAULT_SPACE_ID || value === DEFAULT_SPACE_SLUG) {
      return {
        id: DEFAULT_SPACE_ID,
        name: DEFAULT_SPACE_NAME,
        slug: DEFAULT_SPACE_SLUG,
        version: 1,
        createdAt: "",
        updatedAt: "",
      };
    }
    return null;
  }
  const cached = cache?.refs.get(value);
  if (cached) return cached;
  const pending = db.query<SpaceRow>(
    `select id, name, slug, version, created_at, updated_at
     from spaces
     where id = $1 or slug = $2
     limit 1`,
    [value, value.toLowerCase()],
  ).then((res) => (res.rows[0] ? toSpace(res.rows[0]) : null));
  cache?.refs.set(value, pending);
  return pending;
}

export function isBoardWideApiPath(path: string): boolean {
  return (
    path === "/api/health" ||
    path === "/api/config" ||
    path === "/api/auth/login" ||
    path === "/api/auth/logout" ||
    path === "/api/settings" ||
    path === "/api/spaces" ||
    path.startsWith("/api/spaces/") ||
    path === "/api/backups" ||
    path.startsWith("/api/backups/") ||
    path === "/api/auth/password" ||
    path.startsWith("/api/auth/") ||
    path === "/api/first-run" ||
    path.startsWith("/api/sessions") ||
    path === "/api/allowed-hosts" ||
    path.startsWith("/api/allowed-hosts/") ||
    path === "/api/public-url" ||
    path === "/api/webhooks/revoke-grandfathered-lan-http" ||
    path === "/api/connect/test" ||
    path === "/api/audit"
  );
}
