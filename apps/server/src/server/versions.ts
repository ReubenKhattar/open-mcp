import type { Context } from "hono";
import {
  etagFor,
  isVersionConflictError,
  isVersionRequiredError,
  parseIfMatch,
  readExpectedVersion,
  redactConflictCurrent,
} from "@open-mcp/tools-notes";

export function expectedVersionFrom(c: Context, body?: Record<string, unknown>): number | null {
  return parseIfMatch(c.req.header("if-match")) ?? readExpectedVersion(body);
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
  const message = err instanceof Error ? err.message : fallback;
  const notFound = /not found/i.test(message);
  return c.json({ error: notFound ? "not_found" : message, ...(notFound ? { code: "not_found" } : {}) }, notFound ? 404 : status);
}

export function setEtag(c: Context, version: number) {
  c.header("ETag", etagFor(version));
}
