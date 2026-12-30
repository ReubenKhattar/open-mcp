import { randomToken, sha256Base64Url, sha256Hex } from "./crypto.js";
import type { DbClient } from "./db.js";
import { currentSpaceId, DEFAULT_SPACE_ID } from "./space.js";

const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_SEC = 30 * 24 * 60 * 60;

export interface OAuthClientRecord {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: string;
}

export interface OAuthTokenRecord {
  userId: string;
  clientId: string;
  expiresAt: string;
  spaceId: string;
}

export function publicOriginFromRequest(
  request: Request,
  configuredOrigin?: string,
  trustProxy = false,
): string {
  if (configuredOrigin?.trim()) {
    return configuredOrigin.trim().replace(/\/+$/, "");
  }
  const proto = trustProxy
    ? (request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(/:$/, ""))
    : new URL(request.url).protocol.replace(/:$/, "");
  const host = trustProxy
    ? (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host)
    : (request.headers.get("host") ?? new URL(request.url).host);
  return `${proto}://${host}`;
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

export class OAuthStore {
  constructor(private readonly db: DbClient) {}

  async registerClient(input: {
    redirectUris: string[];
    clientName?: string;
    tokenEndpointAuthMethod?: string;
  }): Promise<OAuthClientRecord> {
    const validUris = input.redirectUris
      .map((u) => String(u ?? "").trim())
      .filter((u) => {
        try {
          const parsed = new URL(u);
          return parsed.protocol === "https:" || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
        } catch {
          return false;
        }
      });
    if (validUris.length === 0) {
      throw new Error("At least one valid redirect_uri is required");
    }

    const clientId = randomToken("omcp_client_", 16);
    const clientName = (input.clientName ?? "").trim().slice(0, 120);
    const authMethod = input.tokenEndpointAuthMethod === "none" ? "none" : "none";

    await this.db.query(
      `insert into mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method)
       values ($1, $2, $3, $4)`,
      [clientId, clientName, JSON.stringify(validUris), authMethod],
    );

    return {
      clientId,
      clientName,
      redirectUris: validUris,
      tokenEndpointAuthMethod: authMethod,
    };
  }

  async getClient(clientId: string): Promise<OAuthClientRecord | null> {
    const res = await this.db.query<{
      client_id: string;
      client_name: string;
      redirect_uris: string;
      token_endpoint_auth_method: string;
    }>(
      `select client_id, client_name, redirect_uris, token_endpoint_auth_method
       from mcp_oauth_clients where client_id = $1 limit 1`,
      [clientId],
    );
    const row = res.rows[0];
    if (!row) return null;
    let redirectUris: string[] = [];
    try {
      const parsed = JSON.parse(row.redirect_uris);
      if (Array.isArray(parsed)) redirectUris = parsed.map(String);
    } catch {
      redirectUris = [];
    }
    return {
      clientId: row.client_id,
      clientName: row.client_name ?? "",
      redirectUris,
      tokenEndpointAuthMethod: row.token_endpoint_auth_method,
    };
  }

  async createAuthorizationCode(input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    spaceId?: string;
  }): Promise<string> {
    const client = await this.getClient(input.clientId);
    if (!client) throw new Error("invalid_client");
    if (!client.redirectUris.includes(input.redirectUri)) {
      throw new Error("invalid_redirect_uri");
    }
    if (!input.codeChallenge || input.codeChallenge.length < 32) {
      throw new Error("invalid_code_challenge");
    }

    const code = randomToken("omcp_code_", 24);
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
    try {
      await this.db.query(
        `insert into mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at, space_id)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [sha256Hex(code), input.clientId, input.userId, input.redirectUri, input.codeChallenge, expiresAt, input.spaceId?.trim() || currentSpaceId()],
      );
    } catch {
      await this.db.query(
        `insert into mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
         values ($1, $2, $3, $4, $5, $6)`,
        [sha256Hex(code), input.clientId, input.userId, input.redirectUri, input.codeChallenge, expiresAt],
      );
    }
    return code;
  }

  async exchangeAuthorizationCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{ access_token: string; token_type: "Bearer"; expires_in: number }> {
    const digest = sha256Hex(input.code);
    const res = await this.db.query<{
      client_id: string;
      user_id: string;
      redirect_uri: string;
      code_challenge: string;
      expires_at: string | Date;
      space_id?: string | null;
    }>(
      `select *
       from mcp_oauth_codes where code_hash = $1 limit 1`,
      [digest],
    );
    await this.db.query("delete from mcp_oauth_codes where code_hash = $1", [digest]);

    const row = res.rows[0];
    if (!row) throw new Error("invalid_grant");

    const expiresMs = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(row.expires_at);
    if (expiresMs < Date.now()) throw new Error("invalid_grant");
    if (row.client_id !== input.clientId) throw new Error("invalid_grant");
    if (row.redirect_uri !== input.redirectUri) throw new Error("invalid_grant");

    const computedChallenge = sha256Base64Url(input.codeVerifier);
    if (computedChallenge !== row.code_challenge) {
      throw new Error("invalid_grant");
    }

    const accessToken = randomToken("omcp_oauth_", 24);
    const tokenExpiresAt = new Date(Date.now() + ACCESS_TTL_SEC * 1000).toISOString();
    const spaceId = row.space_id?.trim() || currentSpaceId() || DEFAULT_SPACE_ID;
    try {
      await this.db.query(
        `insert into mcp_oauth_tokens (token_hash, user_id, client_id, expires_at, space_id)
         values ($1, $2, $3, $4, $5)`,
        [sha256Hex(accessToken), row.user_id, input.clientId, tokenExpiresAt, spaceId],
      );
    } catch {
      await this.db.query(
        `insert into mcp_oauth_tokens (token_hash, user_id, client_id, expires_at)
         values ($1, $2, $3, $4)`,
        [sha256Hex(accessToken), row.user_id, input.clientId, tokenExpiresAt],
      );
    }

    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SEC,
    };
  }

  async verifyAccessToken(token: string): Promise<OAuthTokenRecord | null> {
    if (!token.startsWith("omcp_oauth_")) return null;
    const digest = sha256Hex(token);
    const res = await this.db.query<{
      user_id: string;
      client_id: string;
      expires_at: string | Date;
      space_id?: string | null;
    }>(
      `select *
       from mcp_oauth_tokens where token_hash = $1 limit 1`,
      [digest],
    );
    const row = res.rows[0];
    if (!row) return null;
    const expiresMs = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(row.expires_at);
    if (expiresMs < Date.now()) {
      await this.db.query("delete from mcp_oauth_tokens where token_hash = $1", [digest]);
      return null;
    }
    return {
      userId: row.user_id,
      clientId: row.client_id,
      expiresAt: new Date(expiresMs).toISOString(),
      spaceId: row.space_id?.trim() || DEFAULT_SPACE_ID,
    };
  }
}
