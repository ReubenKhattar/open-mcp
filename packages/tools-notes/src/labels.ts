export function normalizeLabel(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9:_-]/g, "")
    .slice(0, 48);
}

export function parseLabelList(value: unknown): string[] {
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
    const label = normalizeLabel(item);
    if (label && !out.includes(label)) out.push(label);
    if (out.length >= 32) break;
  }
  return out;
}

export function serializeLabelList(labels: unknown): string {
  return JSON.stringify(parseLabelList(labels));
}

export function recordLabels(input: { tags?: string[]; audience?: string }): string[] {
  const out = parseLabelList(input.tags ?? []);
  const audience = normalizeLabel(input.audience ?? "");
  if (audience && !out.includes(audience)) out.push(audience);
  if (audience && !audience.startsWith("for:")) {
    const prefixed = normalizeLabel(`for:${audience}`);
    if (prefixed && !out.includes(prefixed)) out.push(prefixed);
  }
  return out;
}

export function labelsIntersect(subscribed: string[], record: string[]): boolean {
  if (subscribed.length === 0 || record.length === 0) return false;
  const have = new Set(record.map((item) => normalizeLabel(item)).filter(Boolean));
  return subscribed.some((label) => have.has(normalizeLabel(label)));
}

export interface LabelFilters {
  include: string[];
  exclude: string[];
  entries: string[];
}

function rawLabelEntries(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : value.split(",");
    } catch {
      return value.split(",");
    }
  }
  return [];
}

export function parseLabelFilterEntry(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const exclude = raw.startsWith("-");
  const label = normalizeLabel(exclude ? raw.slice(1) : raw);
  if (!label) return null;
  return exclude ? `-${label}` : label;
}

export function parseLabelFilters(value: unknown, options: { strict?: boolean } = {}): LabelFilters {
  const include: string[] = [];
  const exclude: string[] = [];
  const entries: string[] = [];
  for (const item of rawLabelEntries(value)) {
    const parsed = parseLabelFilterEntry(item);
    if (!parsed) {
      if (options.strict && String(item ?? "").trim()) {
        throw new Error(`Invalid label filter "${String(item).trim()}". Use a label such as for:alfred or an exclude such as -watchdog.`);
      }
      continue;
    }
    if (entries.includes(parsed)) continue;
    entries.push(parsed);
    if (parsed.startsWith("-")) exclude.push(parsed.slice(1));
    else include.push(parsed);
    if (entries.length >= 32) break;
  }
  return { include, exclude, entries };
}

export function serializeLabelFilters(value: unknown, options: { strict?: boolean } = {}): string {
  return JSON.stringify(parseLabelFilters(value, options).entries);
}

export function globalHookMatchesLabels(filters: unknown, record: string[]): boolean {
  const parsed = parseLabelFilters(filters);
  const have = new Set(record.map((item) => normalizeLabel(item)).filter(Boolean));
  if (parsed.exclude.some((label) => have.has(label))) return false;
  if (parsed.include.length === 0) return true;
  return parsed.include.some((label) => have.has(label));
}

export function subscriptionMatchesLabels(subscribed: unknown, record: string[]): boolean {
  const parsed = parseLabelFilters(subscribed);
  const have = new Set(record.map((item) => normalizeLabel(item)).filter(Boolean));
  if (parsed.exclude.some((label) => have.has(label))) return false;
  if (parsed.include.length === 0) return false;
  return parsed.include.some((label) => have.has(label));
}
