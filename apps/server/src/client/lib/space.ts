export const SPACE_HEADER = "X-Open-MCP-Space";
export const DEFAULT_SPACE_ID = "spc_default";
export const DEFAULT_SPACE_SLUG = "default";
export const SPACE_STORAGE_KEY = "open-mcp-space";

export interface SpaceRecord {
  id: string;
  name: string;
  slug: string;
  isDefault?: boolean;
}

export function readStoredSpaceId(): string {
  try {
    return localStorage.getItem(SPACE_STORAGE_KEY) || DEFAULT_SPACE_ID;
  } catch {
    return DEFAULT_SPACE_ID;
  }
}

export function writeStoredSpaceId(id: string): void {
  try {
    localStorage.setItem(SPACE_STORAGE_KEY, id);
  } catch {
    // Ignore storage access issues.
  }
}

export function fallbackSpaces(): SpaceRecord[] {
  return [{ id: DEFAULT_SPACE_ID, name: "Default", slug: DEFAULT_SPACE_SLUG, isDefault: true }];
}
