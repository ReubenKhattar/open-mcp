import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ApiKeyStore,
  AuthRateLimiter,
  CORE_MIGRATIONS,
  createDbClient,
  createMcpHttpHandler,
  defineToolModule,
  McpToolRegistry,
  OAuthStore,
  runMigrations,
  sha256Base64Url,
  type DbClient,
} from "../src/index.js";

describe("@open-mcp/core", () => {
  let db: DbClient;
  let keyStore: ApiKeyStore;
  let oauthStore: OAuthStore;
  let handler: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, CORE_MIGRATIONS);

    keyStore = new ApiKeyStore(db);
    oauthStore = new OAuthStore(db);

    const registry = new McpToolRegistry();
    registry.register(
      defineToolModule({
        name: "echo",
        tools: [
          {
            name: "echo_text",
            description: "Echoes text back with caller identity.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
              additionalProperties: false,
            },
            async handler(args, ctx) {
              return {
                text: `${ctx.identity.label}: ${String(args.text ?? "")}`,
                target: "echo",
              };
            },
          },
        ],
      }),
    );

    handler = createMcpHttpHandler({
      registry,
      keyStore,
      oauthStore,
      rateLimiter: new AuthRateLimiter({ maxAttempts: 3, windowMs: 60_000 }),
      serverName: "test-open-mcp",
      staticToken: "static-secret-token",
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("commits and rolls back withTransaction", async () => {
    await db.query("create table if not exists tx_probe (id text primary key)");
    await db.withTransaction(async (tx) => {
      await tx.query("insert into tx_probe (id) values ($1)", ["kept"]);
    });
    await expect(
      db.withTransaction(async (tx) => {
        await tx.query("insert into tx_probe (id) values ($1)", ["rolled"]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const rows = await db.query<{ id: string }>("select id from tx_probe order by id");
    expect(rows.rows.map((row) => row.id)).toEqual(["kept"]);
  });

  it("reuses the outer transaction for nested withTransaction calls", async () => {
    await db.query("create table if not exists tx_nested (id text primary key)");
    await db.withTransaction(async (tx) => {
      await tx.query("insert into tx_nested (id) values ($1)", ["outer"]);
      await db.withTransaction(async (inner) => {
        await inner.query("insert into tx_nested (id) values ($1)", ["inner"]);
      });
    });
    const rows = await db.query<{ id: string }>("select id from tx_nested order by id");
    expect(rows.rows.map((row) => row.id)).toEqual(["inner", "outer"]);
  });

  it("keeps concurrent writes out of an open PGlite transaction", async () => {
    await db.query("create table if not exists tx_concurrent (id text primary key, note text not null)");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const txPromise = db.withTransaction(async (tx) => {
      await tx.query("insert into tx_concurrent (id, note) values ($1, $2)", ["inside", "tx"]);
      await held;
      const mid = await tx.query<{ id: string }>("select id from tx_concurrent where id = 'outside'");
      expect(mid.rows).toHaveLength(0);
    });
    const outside = db.query("insert into tx_concurrent (id, note) values ($1, $2)", ["outside", "parallel"]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    release();
    await txPromise;
    await outside;
    const after = await db.query<{ id: string }>("select id from tx_concurrent order by id");
    expect(after.rows.map((row) => row.id)).toEqual(["inside", "outside"]);
  });

  it("handles CORS preflight, initialize, ping, and tools/list", async () => {
    const optRes = await handler(new Request("http://localhost:3000/mcp", { method: "OPTIONS" }));
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

    const created = await keyStore.createKey({ label: "handshake-client" });
    const authHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${created.token}`,
    };

    const initRes = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        }),
      }),
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("test-open-mcp");

    const batchRes = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 2, method: "ping" },
          { jsonrpc: "2.0", id: 3, method: "tools/list" },
        ]),
      }),
    );
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as { id: number; result: { tools?: { name: string }[] } }[];
    expect(batchJson).toHaveLength(2);
    expect(batchJson[1].result.tools?.[0].name).toBe("echo_text");
  });

  it("rejects unauthenticated POST /mcp methods with 401 and WWW-Authenticate", async () => {
    const methods = [
      { jsonrpc: "2.0", id: 40, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      { jsonrpc: "2.0", id: 41, method: "tools/list" },
      { jsonrpc: "2.0", id: 42, method: "tools/call", params: { name: "echo_text", arguments: { text: "nope" } } },
      { jsonrpc: "2.0", id: 43, method: "ping" },
    ];

    for (const body of methods) {
      const res = await handler(
        new Request("http://localhost:3000/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("oauth-protected-resource");
    }

    const getRes = await handler(new Request("http://localhost:3000/mcp", { method: "GET" }));
    expect(getRes.status).toBe(401);
    expect(getRes.headers.get("www-authenticate")).toContain("Bearer");

    const deleteRes = await handler(new Request("http://localhost:3000/mcp", { method: "DELETE" }));
    expect(deleteRes.status).toBe(401);
  });

  it("rejects invalid Bearer tokens on POST /mcp with 401", async () => {
    const res = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer omcp_not_a_real_key",
          "x-forwarded-for": "198.51.100.20",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 44, method: "tools/list" }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("oauth-protected-resource");
  });

  it("accepts a valid omcp_ Bearer token on POST /mcp tools/list", async () => {
    const created = await keyStore.createKey({ label: "list-client" });
    const res = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${created.token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 45, method: "tools/list" }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { tools: { name: string }[] } };
    expect(json.result.tools[0]?.name).toBe("echo_text");
  });

  it("returns 401 with WWW-Authenticate challenge when unauthenticated on tools/call", async () => {
    const res = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: { name: "echo_text", arguments: { text: "hello" } },
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("oauth-protected-resource");
  });

  it("supports omcp_ API key auth, SSE mode, audit logging, and revocation", async () => {
    const created = await keyStore.createKey({ label: "worker-alpha", note: "test key" });
    expect(created.token.startsWith("omcp_")).toBe(true);

    const sseRes = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: `Bearer ${created.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: { name: "echo_text", arguments: { text: "hi" } },
        }),
      }),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("worker-alpha: hi");

    const events = await keyStore.listEvents({ keyId: created.key.id });
    expect(events.some((e) => e.kind === "tool_call" && e.tool === "echo_text" && e.ok === true)).toBe(true);

    const revoked = await keyStore.revokeKey(created.key.id);
    expect(revoked?.status).toBe("revoked");

    const afterRevoke = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${created.token}`,
          "x-forwarded-for": "10.0.0.5",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 12,
          method: "tools/call",
          params: { name: "echo_text", arguments: { text: "blocked" } },
        }),
      }),
    );
    expect(afterRevoke.status).toBe(401);
  });

  it("supports full OAuth 2.1 + PKCE flow and rejects bad verifiers", async () => {
    const client = await oauthStore.registerClient({
      clientName: "Test Client",
      redirectUris: ["http://localhost:9999/callback"],
    });
    const verifier = "verifier-string-that-is-at-least-43-characters-long-123456";
    const challenge = sha256Base64Url(verifier);

    const code = await oauthStore.createAuthorizationCode({
      clientId: client.clientId,
      userId: "alice",
      redirectUri: "http://localhost:9999/callback",
      codeChallenge: challenge,
    });

    const tokenRes = await oauthStore.exchangeAuthorizationCode({
      code,
      clientId: client.clientId,
      redirectUri: "http://localhost:9999/callback",
      codeVerifier: verifier,
    });
    expect(tokenRes.access_token.startsWith("omcp_oauth_")).toBe(true);

    const callRes = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tokenRes.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 20,
          method: "tools/call",
          params: { name: "echo_text", arguments: { text: "via-oauth" } },
        }),
      }),
    );
    expect(callRes.status).toBe(200);
    const json = (await callRes.json()) as { result: { content: { text: string }[] } };
    expect(json.result.content[0].text).toBe("alice: via-oauth");

    // Reusing code or wrong verifier must fail
    await expect(
      oauthStore.exchangeAuthorizationCode({
        code,
        clientId: client.clientId,
        redirectUri: "http://localhost:9999/callback",
        codeVerifier: "wrong-verifier",
      }),
    ).rejects.toThrow("invalid_grant");
  });

  it("rate limits repeated failed auth attempts per IP", async () => {
    const ip = "203.0.113.42";
    for (let i = 0; i < 3; i++) {
      const res = await handler(
        new Request("http://localhost:3000/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer omcp_invalid_token",
            "x-forwarded-for": ip,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 30 + i, method: "ping" }),
        }),
      );
      expect(res.status).toBe(401);
    }

    const limited = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer static-secret-token",
          "x-forwarded-for": ip,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 39, method: "ping" }),
      }),
    );
    expect(limited.status).toBe(429);
  });
});
