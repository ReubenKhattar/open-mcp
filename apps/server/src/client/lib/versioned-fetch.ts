import { ApiError, apiFetch, versionHeaders } from "../api";

export const CHANGED_ELSEWHERE_RELOADED = "Changed elsewhere, reloaded.";

export function isVersionConflict(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 409 || err.code === "version_conflict");
}

export async function versionedFetch<T>(path: string, version: number | undefined, init: RequestInit = {}): Promise<T> {
  if (!version) {
    throw new ApiError("Reload this record and try again.", 428, "version_required");
  }
  const headers = new Headers(init.headers);
  const match = versionHeaders(version)["If-Match"];
  if (match) headers.set("If-Match", match);
  return apiFetch<T>(path, { ...init, headers });
}
