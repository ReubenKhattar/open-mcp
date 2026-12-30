export const TEST_ADMIN_PASSWORD = "test-admin-password-not-a-secret";
export const TEST_ORIGIN = "http://127.0.0.1:3000";

export function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
    ...extra,
  };
}

export function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    origin: TEST_ORIGIN,
    ...extra,
  };
}
