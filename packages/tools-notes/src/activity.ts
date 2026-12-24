import { ACTIVITY_KINDS, type ActivityKind } from "./types.js";

export function parseActivityKind(value: unknown): ActivityKind {
  const raw = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (ACTIVITY_KINDS as readonly string[]).includes(raw) ? (raw as ActivityKind) : "updated";
}

export function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
