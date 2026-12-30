export const MCP_VERSION_CONFLICT = -32009;

export function versionConflictMessage(version: number): string {
  return `Version conflict: current version is ${version}. Reload and retry.`;
}

const SECRET_FIELD = /(?:_enc|_encrypted)$/i;

export function redactConflictCurrent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redactConflictCurrent(item));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_FIELD.test(key)) continue;
    out[key] = redactConflictCurrent(nested);
  }
  return out;
}

export class VersionConflictError extends Error {
  readonly code = "version_conflict" as const;
  readonly current: unknown;
  readonly currentVersion: number;

  constructor(current: unknown, currentVersion: number) {
    super(versionConflictMessage(currentVersion));
    this.name = "VersionConflictError";
    this.current = redactConflictCurrent(current);
    this.currentVersion = currentVersion;
  }
}

export class VersionRequiredError extends Error {
  readonly code = "version_required" as const;

  constructor() {
    super("Version required.");
    this.name = "VersionRequiredError";
  }
}

export const MAX_VERSION = 2147483647;

export class InvalidIfMatchError extends Error {
  readonly code = "invalid_if_match" as const;

  constructor() {
    super('If-Match must be a quoted ETag ("5") or a bare integer (5), with no surrounding whitespace.');
    this.name = "InvalidIfMatchError";
  }
}

export function parseVersionValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_VERSION) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return parsed >= 1 && parsed <= MAX_VERSION ? parsed : null;
  }
  return null;
}

export function parseIfMatch(header: string | undefined | null): number | null {
  const raw = String(header ?? "");
  if (!raw) return null;
  const quoted = raw.match(/^"([1-9]\d*)"$/);
  const bare = raw.match(/^([1-9]\d*)$/);
  const digits = quoted?.[1] ?? bare?.[1];
  if (!digits) throw new InvalidIfMatchError();
  const parsed = parseVersionValue(digits);
  if (parsed == null) throw new InvalidIfMatchError();
  return parsed;
}

export function isInvalidIfMatchError(err: unknown): err is InvalidIfMatchError {
  return Boolean(err && typeof err === "object" && (err as { code?: string }).code === "invalid_if_match");
}

export function etagFor(version: number): string {
  return `"${version}"`;
}

export function readExpectedVersion(source: Record<string, unknown> | undefined): number | null {
  if (!source) return null;
  return (
    parseVersionValue(source.expected_version) ??
    parseVersionValue(source.expectedVersion) ??
    parseVersionValue(source.version)
  );
}

export function isVersionConflictError(err: unknown): err is VersionConflictError {
  return Boolean(err && typeof err === "object" && (err as { code?: string }).code === "version_conflict");
}

export function isVersionRequiredError(err: unknown): err is VersionRequiredError {
  return Boolean(err && typeof err === "object" && (err as { code?: string }).code === "version_required");
}
