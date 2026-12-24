export function parseIsoTimestamp(value: unknown, field = "timestamp"): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) throw new Error(`Invalid ${field}: ${raw}`);
  return new Date(ms).toISOString();
}

export function isActiveRecord(note: { status?: string; trashedAt?: string }): boolean {
  return !note.trashedAt && note.status !== "done";
}

export function isOverdue(
  note: { dueAt?: string; status?: string; trashedAt?: string },
  now = Date.now(),
): boolean {
  if (!isActiveRecord(note) || !note.dueAt) return false;
  const due = Date.parse(note.dueAt);
  return !Number.isNaN(due) && due < now;
}

export function isSlaBreached(
  note: { slaAt?: string; status?: string; trashedAt?: string },
  now = Date.now(),
): boolean {
  if (!isActiveRecord(note) || !note.slaAt) return false;
  const sla = Date.parse(note.slaAt);
  return !Number.isNaN(sla) && sla < now;
}
