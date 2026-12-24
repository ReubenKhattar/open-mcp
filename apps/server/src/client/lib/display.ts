import type { BoardNote, NoteKind, NotePriority, NoteStatus } from "../api";

export type DisplayStatus = "open" | "in_progress" | "done" | "blocked";

export function shortId(id: string): string {
  const compact = id.replace(/-/g, "");
  return compact.slice(0, 8).toUpperCase();
}

export function displayStatus(note: Pick<BoardNote, "status" | "kind">): DisplayStatus {
  if (note.status === "claimed") return "in_progress";
  if (note.status === "done") return "done";
  if (note.status === "blocked") return "blocked";
  return "open";
}

export function statusLabel(status: DisplayStatus): string {
  if (status === "in_progress") return "In Progress";
  if (status === "done") return "Done";
  if (status === "blocked") return "Blocked";
  return "Open";
}

export function memberName(member: { name: string } | null | undefined, fallback = ""): string {
  return member?.name || fallback;
}

export function kindLabel(kind: NoteKind): string {
  if (kind === "handoff") return "Handoff";
  if (kind === "task") return "Task";
  return "Note";
}

export function priorityLabel(priority: NotePriority | string | undefined): string {
  const value = (priority || "normal").toLowerCase();
  if (value === "critical") return "Critical";
  if (value === "high") return "High";
  if (value === "low") return "Low";
  return "Normal";
}

export function previewLine(body: string): string {
  const flat = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "No description";
  return flat.length > 96 ? `${flat.slice(0, 96)}…` : flat;
}

export function relativeTime(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "—";
  const delta = Date.now() - then;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return "Just now";
  if (delta < hour) return `${Math.floor(delta / minute)}m ago`;
  if (delta < day) return `${Math.floor(delta / hour)}h ago`;
  if (delta < 7 * day) return `${Math.floor(delta / day)}d ago`;
  return new Date(then).toLocaleDateString();
}

export function formatStamp(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "—";
  return new Date(then).toLocaleString();
}

export function isQueueItem(note: BoardNote): boolean {
  return !note.trashedAt && note.kind !== "note" && note.status !== "done";
}

export function matchesStatusFilter(note: BoardNote, filter: string): boolean {
  if (!filter) return true;
  return displayStatus(note) === filter;
}

export function toggleChecklistLine(body: string, index: number): string {
  let seen = -1;
  return body
    .split("\n")
    .map((line) => {
      const match = /^(\s*[-*]\s+)\[([ xX])\](\s+.*)$/.exec(line);
      if (!match) return line;
      seen += 1;
      if (seen !== index) return line;
      const checked = match[2] !== " ";
      return `${match[1]}[${checked ? " " : "x"}]${match[3]}`;
    })
    .join("\n");
}

export function emptyStatusForKind(kind: NoteKind): NoteStatus {
  return kind === "note" ? "" : "open";
}

export function isOverdue(note: Pick<BoardNote, "dueAt" | "status" | "trashedAt">, now = Date.now()): boolean {
  if (note.trashedAt || note.status === "done" || !note.dueAt) return false;
  const due = Date.parse(note.dueAt);
  return !Number.isNaN(due) && due < now;
}

export function toDatetimeLocal(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDatetimeLocal(value: string): string {
  if (!value.trim()) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
