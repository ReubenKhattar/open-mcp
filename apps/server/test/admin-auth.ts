export const TEST_ADMIN_PASSWORD = "test-admin-password-not-a-secret";

export function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
    ...extra,
  };
}
