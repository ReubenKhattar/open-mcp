const SESSION_COOKIES = new Set(["omcp_admin", "omcp_setup"]);

function looksLikeOmcpCredential(value: string): boolean {
  return value.includes("omcp_");
}

function wellFormedBearer(authorization: string): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1] ?? null;
}

function wellFormedApiKeyHeader(value: string): boolean {
  const token = value.trim();
  return token.startsWith("omcp_") && !/\s/.test(token);
}

export function presentedWellFormedOmcpBearer(authorization: string | undefined): boolean {
  const token = wellFormedBearer(authorization ?? "");
  return Boolean(token?.startsWith("omcp_"));
}

export function blocksOpenAdminFallback(request: Request): boolean {
  const url = new URL(request.url);
  for (const value of url.searchParams.values()) {
    if (looksLikeOmcpCredential(value)) return true;
  }

  const authorization = request.headers.get("authorization");
  if (authorization != null && authorization.trim() !== "") {
    // A well-formed Bearer stays on the normal key or admin path. Any other
    // Authorization form, including a bare omcp_ key, must not fall back to open admin.
    if (!wellFormedBearer(authorization)) return true;
  }

  let blockedHeader = false;
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === "authorization" || lower === "cookie" || lower === "x-admin-token") return;
    if (lower === "x-api-key" && wellFormedApiKeyHeader(value)) {
      // Same credential as Authorization: Bearer. REST verifies it with the key store.
    } else if (/(^|-)api[-_]?key$/.test(lower) || lower === "x-api-key" || lower === "api-key") {
      if (looksLikeOmcpCredential(value)) blockedHeader = true;
    } else if (looksLikeOmcpCredential(value) && lower.startsWith("x-")) {
      if (lower.includes("key") || lower.includes("token")) blockedHeader = true;
    }
  });
  if (blockedHeader) return true;

  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name || SESSION_COOKIES.has(name)) continue;
    if (looksLikeOmcpCredential(value)) return true;
  }

  return false;
}
