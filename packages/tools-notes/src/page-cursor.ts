export interface PageCursor {
  v: 1;
  space: string;
  id: string;
  at: string;
  extra?: string;
}

export function encodePageCursor(cursor: PageCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodePageCursor(raw: string | undefined, space: string): PageCursor | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<PageCursor>;
    if (parsed.v !== 1 || !parsed.id || !parsed.at || parsed.space !== space) {
      throw new Error("Invalid cursor");
    }
    return {
      v: 1,
      space: parsed.space,
      id: String(parsed.id),
      at: String(parsed.at),
      extra: parsed.extra ? String(parsed.extra) : undefined,
    };
  } catch {
    throw new Error("Invalid cursor");
  }
}

export function clampPageLimit(raw: unknown, fallback = 50, cap = 100): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.max(Math.floor(value), 1), cap);
}
