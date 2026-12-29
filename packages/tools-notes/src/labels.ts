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
