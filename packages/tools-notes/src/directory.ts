import { slugify } from "./match.js";
import {
  ROUTING_EVENTS,
  type ActorRef,
  type DirectoryMember,
  type MemberKind,
  type MemberSummary,
  type RoutingEvent,
} from "./types.js";

export const DEFAULT_WEBHOOK_EVENTS: RoutingEvent[] = [...ROUTING_EVENTS];

export function normalizeHandle(value: string): string {
  return slugify(value).slice(0, 64);
}

export function deriveHandleFromName(name: string): string {
  return normalizeHandle(name);
}

export function parseMemberKind(value: unknown): MemberKind {
  return String(value ?? "").trim().toLowerCase() === "bot" ? "bot" : "user";
}

export function parseWebhookEvents(value: unknown): RoutingEvent[] {
  const allowed = new Set<string>(ROUTING_EVENTS);
  let raw: unknown[] = [];
  if (Array.isArray(value)) {
    raw = value;
  } else if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      raw = Array.isArray(parsed) ? parsed : value.split(",");
    } catch {
      raw = value.split(",");
    }
  }
  const out: RoutingEvent[] = [];
  for (const item of raw) {
    const event = String(item ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_") as RoutingEvent;
    if (allowed.has(event) && !out.includes(event)) out.push(event);
  }
  return out.length > 0 ? out : [...DEFAULT_WEBHOOK_EVENTS];
}

export function serializeWebhookEvents(events: RoutingEvent[] | undefined): string {
  return JSON.stringify(parseWebhookEvents(events ?? DEFAULT_WEBHOOK_EVENTS));
}

export function parseWatchList(value: unknown): string[] {
  let raw: unknown[] = [];
  if (Array.isArray(value)) {
    raw = value;
  } else if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      raw = Array.isArray(parsed) ? parsed : value.split(",");
    } catch {
      raw = value.split(",");
    }
  }
  const out: string[] = [];
  for (const item of raw) {
    const id = String(item ?? "").trim();
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= 32) break;
  }
  return out;
}

export function serializeWatchList(ids: string[]): string {
  return JSON.stringify(parseWatchList(ids));
}

export function toMemberSummary(member: DirectoryMember | null | undefined): MemberSummary | null {
  if (!member) return null;
  return {
    id: member.id,
    name: member.name,
    handle: member.handle,
    kind: member.kind,
    role: member.role,
  };
}

export function toActorRef(member: DirectoryMember | null | undefined, fallbackName = ""): ActorRef | null {
  if (member) {
    return { id: member.id, handle: member.handle, name: member.name };
  }
  const name = fallbackName.trim();
  if (!name) return null;
  return { id: "", handle: normalizeHandle(name), name };
}

export function memberMatchesQuery(member: DirectoryMember, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return (
    member.id === query.trim() ||
    member.handle === normalizeHandle(query) ||
    member.name.toLowerCase() === q ||
    member.handle === q
  );
}

export function normalizeMemberWebhookUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  url.hash = "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url.toString();
}
