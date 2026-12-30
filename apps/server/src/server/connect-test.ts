const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface ConnectTestInput {
  endpoint?: string;
  secret?: string;
  requestHost?: string;
  publicUrl?: string;
}

export interface ConnectTestResult {
  ok: boolean;
  result: string;
  text: string;
}

function hostnameOf(value: string): string {
  return value.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function allowedHost(host: string, requestHost: string, publicUrl: string): boolean {
  const name = hostnameOf(host);
  if (!name) return false;
  if (LOOPBACK_HOSTS.has(name) || name === "host.docker.internal") return true;
  const requestName = hostnameOf(requestHost.split(":")[0] ?? "");
  if (requestName && name === requestName) return true;
  if (publicUrl) {
    try {
      if (hostnameOf(new URL(publicUrl).hostname) === name) return true;
    } catch {
      // Ignore an invalid Public URL.
    }
  }
  return false;
}

export function normalizeConnectEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Endpoint is required.");
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const url = new URL(withProtocol);
  if (url.username || url.password) throw new Error("Endpoint must not include credentials.");
  const path = url.pathname.replace(/\/+$/, "");
  if (path && path !== "/mcp") throw new Error("Endpoint must be an origin.");
  return `${url.protocol}//${url.host}`;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function fail(endpoint: string, target: "mcp" | "health", reason: string): ConnectTestResult {
  const result = `Tested ${endpoint}/${target === "mcp" ? "mcp" : "api/health"} — ${reason}`;
  return { ok: false, result, text: result };
}

function pass(endpoint: string, detail: string): ConnectTestResult {
  const result = `Tested ${endpoint}/mcp — ${detail}`;
  return { ok: true, result, text: result };
}

export async function runConnectTest(input: ConnectTestInput): Promise<ConnectTestResult> {
  let endpoint: string;
  try {
    endpoint = normalizeConnectEndpoint(String(input.endpoint ?? ""));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Endpoint is invalid.";
    return { ok: false, result: message, text: message };
  }

  const host = new URL(endpoint).hostname;
  if (!allowedHost(host, input.requestHost ?? "", input.publicUrl ?? "")) {
    return fail(endpoint, "mcp", "endpoint host is not allowed");
  }

  try {
    const health = await fetchWithTimeout(`${endpoint}/api/health`, { method: "GET" });
    if (!health.ok) return fail(endpoint, "health", `health returned HTTP ${health.status}`);
  } catch (err) {
    const reason = err instanceof Error && err.name === "AbortError"
      ? "timeout"
      : host === "host.docker.internal"
        ? "host.docker.internal did not resolve from the Board server"
        : "connection refused";
    return fail(endpoint, "health", reason);
  }

  const secret = (input.secret ?? "").trim();
  if (!secret) {
    const result = `Tested ${endpoint}/api/health — health succeeded. The key was not re-sent.`;
    return { ok: true, result, text: result };
  }

  try {
    const mcp = await fetchWithTimeout(`${endpoint}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }),
    });
    if (mcp.status === 401) return fail(endpoint, "mcp", "401");
    if (!mcp.ok) return fail(endpoint, "mcp", `HTTP ${mcp.status}`);
    const body = await mcp.json().catch(() => ({})) as { result?: unknown; error?: { message?: string } };
    if (!body.result) return fail(endpoint, "mcp", body.error?.message || "initialize failed");
    return pass(endpoint, "initialize succeeded");
  } catch (err) {
    const reason = err instanceof Error && err.name === "AbortError" ? "timeout" : "connection refused";
    return fail(endpoint, "mcp", reason);
  }
}
