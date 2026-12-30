import type { Context } from "hono";
import {
  etagFor,
  isInvalidIfMatchError,
  isVersionConflictError,
  isVersionRequiredError,
  parseIfMatch,
  readExpectedVersion,
  redactConflictCurrent,
} from "@open-mcp/tools-notes";

export function expectedVersionFrom(c: Context, body?: Record<string, unknown>): number | null {
  const header = c.req.header("if-match");
  if (header != null && header !== "") return parseIfMatch(header);
  return readExpectedVersion(body);
}

export function invalidIfMatch(c: Context) {
  return c.json({ error: 'If-Match must be a quoted ETag ("5") or a bare integer (5), with no surrounding whitespace.', code: "invalid_if_match" }, 400);
}

export function versionRequired(c: Context) {
  return c.json({ error: "Version required.", code: "version_required" }, 428);
}

export function versionConflict(c: Context, current: unknown) {
  return c.json({ error: "Version conflict.", code: "version_conflict", current: redactConflictCurrent(current) }, 409);
}

export function storeError(c: Context, err: unknown, fallback: string, status: 400 | 404 = 400) {
  if (isVersionConflictError(err)) return versionConflict(c, err.current);
  if (isVersionRequiredError(err)) return versionRequired(c);
  if (isInvalidIfMatchError(err)) return invalidIfMatch(c);
  if (err && typeof err === "object" && "status" in err && "toRestBody" in err && err instanceof Error) {
    const scoped = err as Error & { status: number; toRestBody: () => unknown };
    return c.json(scoped.toRestBody(), scoped.status as 403 | 404);
  }
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "not_found" || code === "23503") {
    return c.json({ error: "not_found", code: "not_found" }, 404);
  }
  console.error(fallback, err);
  return c.json({ error: fallback, code: "request_failed" }, status);
}

export function setEtag(c: Context, version: number) {
  c.header("ETag", etagFor(version));
}
