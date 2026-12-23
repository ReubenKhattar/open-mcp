import { parseBearer, timingSafeEqualStr } from "./crypto.js";
import type { ApiKeyStore } from "./keys.js";
import { publicOriginFromRequest, type OAuthStore } from "./oauth.js";
import { AuthRateLimiter, clientIpFromRequest } from "./rate-limit.js";
import type { McpAuthIdentity, McpToolRegistry } from "./types.js";

export const SUPPORTED_PROTOCOLS = ["2025-03-26", "2024-11-05"] as const;
export const DEFAULT_MCP_PROTOCOL = "2025-03-26";

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

const PUBLIC_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "ping",
  "tools/list",
  "resources/list",
  "prompts/list",
]);

export interface McpHandlerOptions {
  registry: McpToolRegistry;
  keyStore: ApiKeyStore;
  oauthStore?: OAuthStore;
  rateLimiter?: AuthRateLimiter;
  serverName?: string;
  serverVersion?: string;
  publicOrigin?: string;
  staticToken?: string;
  allowQueryToken?: boolean;
  requireAuthForDiscovery?: boolean;
}

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function mcpCorsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-API-Key, MCP-Protocol-Version, Mcp-Session-Id, Accept",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
    "Access-Control-Max-Age": "86400",
  };
}

function wantsSse(request: Request): boolean {
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("text/event-stream") && !accept.includes("application/json");
}

function encodeResponse(body: unknown, request: Request, status: number, extra?: Record<string, string>): Response {
  const headers = { ...mcpCorsHeaders(), ...extra };
  if (wantsSse(request)) {
    return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
      status,
      headers: {
        ...headers,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function extractToken(request: Request, allowQueryToken: boolean): string | null {
  const bearer = parseBearer(request.headers.get("authorization"));
  if (bearer) return bearer;
  const apiKey = request.headers.get("x-api-key")?.trim();
  if (apiKey) return apiKey;
  if (allowQueryToken) {
    const url = new URL(request.url);
    const queryToken = url.searchParams.get("token")?.trim();
    if (queryToken) return queryToken;
  }
  return null;
}

export function createMcpHttpHandler(options: McpHandlerOptions) {
  const serverName = options.serverName?.trim() || "open-mcp";
  const serverVersion = options.serverVersion?.trim() || "0.1.0";
  const rateLimiter = options.rateLimiter ?? new AuthRateLimiter();
  const allowQueryToken = Boolean(options.allowQueryToken);
  const requireAuthForDiscovery = Boolean(options.requireAuthForDiscovery);

  async function resolveIdentity(token: string | null): Promise<McpAuthIdentity | null> {
    if (!token) return null;

    if (options.staticToken?.trim() && timingSafeEqualStr(token, options.staticToken.trim())) {
      return { kind: "static_token", id: "static", label: "static-token" };
    }

    if (token.startsWith("omcp_oauth_") && options.oauthStore) {
      const oauth = await options.oauthStore.verifyAccessToken(token);
      if (oauth) {
        return { kind: "oauth", id: `oauth:${oauth.clientId}`, label: oauth.userId };
      }
      return null;
    }

    if (token.startsWith("omcp_")) {
      const key = await options.keyStore.verifyToken(token);
      if (key) {
        return { kind: "api_key", id: key.id, label: key.label };
      }
      return null;
    }

    return null;
  }

  function unauthorizedResponse(request: Request): Response {
    const origin = publicOriginFromRequest(request, options.publicOrigin);
    return encodeResponse({ error: "unauthorized" }, request, 401, {
      "WWW-Authenticate": `Bearer realm="open-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    });
  }

  async function handleSingle(
    req: JsonRpcRequest,
    identity: McpAuthIdentity | null,
    request: Request,
  ): Promise<unknown | null> {
    const id: JsonRpcId = req.id ?? null;
    const method = req.method ?? "";
    const params = req.params ?? {};
    const isNotification = req.id === undefined;

    if (isNotification) return null;

    if (!PUBLIC_METHODS.has(method) && !identity) {
      return rpcError(id, -32001, "Unauthorized");
    }

    switch (method) {
      case "initialize": {
        const requested = String(params.protocolVersion ?? "").trim();
        const protocolVersion = (SUPPORTED_PROTOCOLS as readonly string[]).includes(requested)
          ? requested
          : DEFAULT_MCP_PROTOCOL;
        return rpcResult(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: serverName, version: serverVersion },
        });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools: options.registry.listDescriptors() });
      case "resources/list":
        return rpcResult(id, { resources: [] });
      case "prompts/list":
        return rpcResult(id, { prompts: [] });
      case "tools/call": {
        if (!identity) return rpcError(id, -32001, "Unauthorized");
        const toolName = String(params.name ?? "").trim();
        const args =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};

        const result = await options.registry.callTool(toolName, args, { identity, request });

        if (identity.kind === "api_key") {
          await options.keyStore.logEvent({
            keyId: identity.id,
            keyLabel: identity.label,
            kind: "tool_call",
            tool: toolName,
            ok: !result.isError,
            error: result.isError ? result.text.slice(0, 300) : "",
            target: result.target ?? "",
            actor: identity.label,
          }).catch(() => undefined);
        }

        return rpcResult(id, {
          content: [{ type: "text", text: result.text }],
          isError: Boolean(result.isError),
        });
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  return async function handleMcpRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: mcpCorsHeaders() });
    }

    if (request.method === "GET") {
      return new Response(
        JSON.stringify({
          name: serverName,
          version: serverVersion,
          protocol: DEFAULT_MCP_PROTOCOL,
          status: "ok",
          tools: options.registry.listDescriptors().length,
        }),
        {
          status: 200,
          headers: { ...mcpCorsHeaders(), "Content-Type": "application/json; charset=utf-8" },
        },
      );
    }

    if (request.method === "DELETE") {
      return new Response(null, { status: 204, headers: mcpCorsHeaders() });
    }

    if (request.method !== "POST") {
      return encodeResponse({ error: "method_not_allowed" }, request, 405);
    }

    const ip = clientIpFromRequest(request);
    if (rateLimiter.isLimited(ip)) {
      return encodeResponse({ error: "too_many_requests" }, request, 429, {
        "Retry-After": "60",
      });
    }

    const token = extractToken(request, allowQueryToken);
    let identity: McpAuthIdentity | null = null;
    if (token) {
      identity = await resolveIdentity(token);
      if (!identity) {
        rateLimiter.recordFailure(ip);
        return unauthorizedResponse(request);
      }
    }

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return encodeResponse(rpcError(null, -32700, "Parse error"), request, 400);
    }

    const requests: JsonRpcRequest[] = Array.isArray(payload) ? payload : [payload as JsonRpcRequest];
    if (requests.length === 0) {
      return encodeResponse(rpcError(null, -32600, "Invalid Request"), request, 400);
    }

    const needsAuth =
      requireAuthForDiscovery ||
      requests.some((req) => req.id !== undefined && !PUBLIC_METHODS.has(req.method ?? ""));
    if (needsAuth && !identity) {
      return unauthorizedResponse(request);
    }

    const responses = await Promise.all(requests.map((req) => handleSingle(req, identity, request)));
    const filtered = responses.filter((res) => res !== null);

    if (filtered.length === 0) {
      return new Response(null, { status: 202, headers: mcpCorsHeaders() });
    }

    const body = Array.isArray(payload) ? filtered : filtered[0];
    return encodeResponse(body, request, 200);
  };
}
