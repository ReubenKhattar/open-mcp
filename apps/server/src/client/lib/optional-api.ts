import { ApiError, apiFetch } from "../api";

export async function optionalFetch<T>(path: string, init?: RequestInit): Promise<T | null> {
  try {
    return await apiFetch<T>(path, init);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 501)) return null;
    throw err;
  }
}

export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 429 && err.retryAfter) {
      return `${err.message} Retry after ${err.retryAfter} seconds.`;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return fallback;
}
