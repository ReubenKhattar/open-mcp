export const DEFAULT_SPACE_ID = "spc_default";
export const DEFAULT_SPACE_SLUG = "default";

export interface SpaceRef {
  id: string;
  slug: string;
}

export function resolvePublicUrl(explicit?: string): string {
  const raw =
    explicit?.trim() ||
    process.env.OPEN_MCP_BASE_URL?.trim() ||
    process.env.OPEN_MCP_PUBLIC_URL?.trim() ||
    process.env.PUBLIC_URL?.trim() ||
    "";
  return raw.replace(/\/+$/, "");
}

export function buildRecordUrl(publicUrl: string, recordId: string, slug: string): string {
  const id = recordId.trim();
  if (!id) return "";
  const base = resolvePublicUrl(publicUrl);
  const path = `#/work/record/${encodeURIComponent(id)}?space=${encodeURIComponent(slug || DEFAULT_SPACE_SLUG)}`;
  return base ? `${base}${path}` : path;
}

export function enrichSpacePayload(
  payload: unknown,
  space: SpaceRef,
  publicUrl: string,
  recordId?: string,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? { ...(payload as Record<string, unknown>) }
      : { value: payload };
  base.space_id = space.id;
  base.slug = space.slug;
  const id =
    recordId?.trim() ||
    (typeof base.record === "object" && base.record && "id" in (base.record as Record<string, unknown>)
      ? String((base.record as Record<string, unknown>).id ?? "")
      : typeof base.id === "string"
        ? base.id
        : "");
  base.record_url = id ? buildRecordUrl(publicUrl, id, space.slug) : "";
  return base;
}
