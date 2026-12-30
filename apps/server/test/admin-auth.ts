export const TEST_ADMIN_PASSWORD = "test-admin-password-not-a-secret";
export const TEST_ORIGIN = "http://127.0.0.1:3000";

function withDefaultSpace(headers: Record<string, string>, extra: Record<string, string>): Record<string, string> {
  const hasSpace = Object.keys(extra).some((key) => key.toLowerCase() === "x-open-mcp-space");
  if (!hasSpace) headers["X-Open-MCP-Space"] = "spc_default";
  return headers;
}

export function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return withDefaultSpace({
    "content-type": "application/json",
    authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
    ...extra,
  }, extra);
}

export function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return withDefaultSpace({
    "content-type": "application/json",
    origin: TEST_ORIGIN,
    ...extra,
  }, extra);
}
