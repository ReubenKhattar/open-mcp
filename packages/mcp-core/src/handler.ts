import { parseBearer, timingSafeEqualStr } from "./crypto.js";
import type { ApiKeyStore } from "./keys.js";
import { publicOriginFromRequest, type OAuthStore } from "./oauth.js";
import { AuthRateLimiter, clientIpFromRequest } from "./rate-limit.js";
import { DEFAULT_SPACE_ID, mcpTokenSpaceId, runWithSpace } from "./space.js";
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

export interface McpHandlerOptions {
  registry: McpToolRegistry;
  keyStore: ApiKeyStore;
  oauthStore?: OAuthStore;
  rateLimiter?: AuthRateLimiter;
  serverName?: string;
  serverVersion?: string;
  publicOrigin?: string;
  staticToken?: string;
  staticTokenSpace?: string;
  allowQueryToken?: boolean;
  trustProxy?: boolean;
}

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: JsonRpcId, code: number, message: string, data?: Record<string, unknown>) {
  return { jsonrpc: "2.0", id, error: data ? { code, message, data } : { code, message } };
}

function spaceArgMatches(boundSpace: string, spaceArg: string): boolean {
  if (spaceArg === boundSpace) return true;
  if (boundSpace === DEFAULT_SPACE_ID && spaceArg === "default") return true;
  if (boundSpace.startsWith("spc_") && spaceArg === boundSpace.slice(4)) return true;
  return false;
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

  async function resolveIdentity(token: string | null): Promise<McpAuthIdentity | null> {
    if (!token) return null;

    if (options.staticToken?.trim() && timingSafeEqualStr(token, options.staticToken.trim())) {
      return {
        kind: "static_token",
        id: "static",
        label: "static-token",
        spaceId: options.staticTokenSpace?.trim() || mcpTokenSpaceId(),
      };
    }

    if (token.startsWith("omcp_oauth_") && options.oauthStore) {
      const oauth = await options.oauthStore.verifyAccessToken(token);
      if (oauth) {
        return {
          kind: "oauth",
          id: `oauth:${oauth.clientId}`,
          label: oauth.userId,
          spaceId: oauth.spaceId || DEFAULT_SPACE_ID,
        };
      }
      return null;
    }

    if (token.startsWith("omcp_")) {
      const key = await options.keyStore.verifyToken(token);
      if (key) {
        return {
          kind: "api_key",
          id: key.id,
          label: key.label,
          spaceId: key.spaceId || DEFAULT_SPACE_ID,
          ...(key.memberId ? { memberId: key.memberId } : {}),
        };
      }
      return null;
    }

    return null;
  }

  function unauthorizedResponse(request: Request): Response {
    const origin = publicOriginFromRequest(request, options.publicOrigin, Boolean(options.trustProxy));
    return encodeResponse({ error: "unauthorized" }, request, 401, {
      "WWW-Authenticate": `Bearer realm="open-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    });
  }

  async function handleSingle(
    req: JsonRpcRequest,
    identity: McpAuthIdentity,
    request: Request,
  ): Promise<unknown | null> {
    const id: JsonRpcId = req.id ?? null;
    const method = req.method ?? "";
    const params = req.params ?? {};
    const isNotification = req.id === undefined;

    if (isNotification) return null;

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
        const toolName = String(params.name ?? "").trim();
        const args =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};

        const spaceArg = typeof args.space === "string" ? args.space.trim() : "";
        const boundSpace = identity.spaceId || DEFAULT_SPACE_ID;
        if (spaceArg && !spaceArgMatches(boundSpace, spaceArg)) {
          return rpcError(id, -32004, "Not found.");
        }
        const result = await runWithSpace(boundSpace, () =>
          options.registry.callTool(toolName, args, { identity, request }),
        );
        if (result.isError && /actor_override_forbidden/i.test(result.text)) {
          return rpcError(id, -32003, "This key cannot act as another member.", { code: "actor_override_forbidden" });
        }
        if (result.isError && /not found|no matching|foreign key|violates foreign key/i.test(result.text)) {
          return rpcError(id, -32004, "Not found.");
        }
        if (result.isError && /duplicate key|unique constraint|23505|already exists/i.test(result.text)) {
          result.text = "record id already exists";
        }

        if (identity.kind === "api_key") {
          await runWithSpace(boundSpace, () =>
            options.keyStore.logEvent({
              keyId: identity.id,
              keyLabel: identity.label,
              kind: "tool_call",
              tool: toolName,
              ok: !result.isError,
              error: result.isError ? result.text.slice(0, 300) : "",
              target: result.target ?? "",
              actor: identity.label,
              spaceId: boundSpace,
            }),
          ).catch(() => undefined);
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

  async function authenticate(request: Request): Promise<McpAuthIdentity | Response> {
    const ip = clientIpFromRequest(request);
    if (rateLimiter.isLimited(ip)) {
      return encodeResponse({ error: "too_many_requests" }, request, 429, {
        "Retry-After": "60",
      });
    }

    const token = extractToken(request, allowQueryToken);
    if (!token) {
      return unauthorizedResponse(request);
    }

    const identity = await resolveIdentity(token);
    if (!identity) {
      rateLimiter.recordFailure(ip);
      return unauthorizedResponse(request);
    }
    return identity;
  }

  return async function handleMcpRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: mcpCorsHeaders() });
    }

    if (request.method === "GET" || request.method === "DELETE" || request.method === "POST") {
      const auth = await authenticate(request);
      if (auth instanceof Response) return auth;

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

      const responses = await Promise.all(requests.map((req) => handleSingle(req, auth, request)));
      const filtered = responses.filter((res) => res !== null);

      if (filtered.length === 0) {
        return new Response(null, { status: 202, headers: mcpCorsHeaders() });
      }

      const body = Array.isArray(payload) ? filtered : filtered[0];
      return encodeResponse(body, request, 200);
    }

    return encodeResponse({ error: "method_not_allowed" }, request, 405);
  };
}
