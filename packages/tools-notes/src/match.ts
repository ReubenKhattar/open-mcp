import type { BoardNote } from "./types.js";

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function normalizeTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.map((item) => String(item))
    : String(value ?? "").split(",");
  const out: string[] = [];
  for (const item of raw) {
    const tag = item
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9:_-]/g, "")
      .slice(0, 48);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= 16) break;
  }
  return out;
}

export function todayKey(timeZone = process.env.TZ || "UTC"): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === "year")?.value ?? "2026";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    const d = parts.find((p) => p.type === "day")?.value ?? "01";
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function titleScore(title: string, query: string): number {
  const left = title.trim().toLowerCase();
  const right = query.trim().toLowerCase();
  if (!left || !right) return 0;
  if (left === right) return 100;
  if (left.startsWith(right) || right.startsWith(left)) return 80;
  if (left.includes(right) || right.includes(left)) return 60;
  const words = right.split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const hits = words.filter((word) => left.includes(word)).length;
  return hits ? 20 + hits : 0;
}

export function closedLabel(text: string): boolean {
  const label = text.trim().toLowerCase();
  if (/^(shipped|closed|merged|disregard|superseded)\b/.test(label)) return true;
  return /^done\b/.test(label) && !/^done when\b/.test(label);
}

export function alreadyShipped(note: BoardNote): boolean {
  if (note.status === "done") return true;
  if (note.tags.some((tag) => /^(closed|shipped|done|superseded)$/i.test(tag))) return true;
  if (closedLabel(note.title)) return true;
  for (const line of note.body.split("\n")) {
    const heading = line.match(/^#{1,3}\s+(.*)$/);
    if (heading && closedLabel(heading[1])) return true;
    const status = line.replace(/\*/g, "").trim().toLowerCase();
    if (!status.startsWith("status:")) continue;
    const value = status.slice("status:".length).trim();
    if (/^(closed|shipped|done|merged|superseded)\b/.test(value)) return true;
  }
  return false;
}

export function namesPerson(audience: string, target: string): boolean {
  const left = slugify(audience);
  const right = slugify(target);
  if (!left || !right) return false;
  return left === right || audience.trim().toLowerCase() === target.trim().toLowerCase();
}
