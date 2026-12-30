import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiKeyStore,
  CORE_MIGRATIONS,
  createDbClient,
  createMcpHttpHandler,
  DEFAULT_SPACE_ID,
  McpToolRegistry,
  OAuthStore,
  resolveSpaceRef,
  runMigrations,
  runWithSpace,
  type DbClient,
} from "../src/index.js";

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

describe("Space resolution, MCP_TOKEN binding, and OAuth Space binding", () => {
  const opened: DbClient[] = [];
  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function migratedDb(): Promise<DbClient> {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    opened.push(db);
    await runMigrations(db, [
      ...CORE_MIGRATIONS,
      {
        id: "notes_0009_spaces",
        sql: `
          create table if not exists spaces (
            id text primary key,
            name text not null,
            slug text not null unique,
            version integer not null default 1,
            created_at timestamptz not null default now(),
            updated_at timestamptz not null default now()
          );
          insert into spaces (id, name, slug, version)
          values ('spc_default', 'Default', 'default', 1)
          on conflict (id) do nothing;
        `,
      },
      {
        id: "notes_0010_space_columns",
        sql: `
          alter table mcp_keys add column if not exists space_id text not null default 'spc_default';
          alter table mcp_oauth_tokens add column if not exists space_id text not null default 'spc_default';
          alter table mcp_oauth_codes add column if not exists space_id text not null default 'spc_default';
        `,
      },
    ]);
    await db.query(
      `insert into spaces (id, name, slug, version) values ('spc_work', 'Work', 'work', 1)
       on conflict (id) do nothing`,
    );
    return db;
  }

  it("resolves a Space by id or slug and rejects board", async () => {
    const db = await migratedDb();
    expect((await resolveSpaceRef(db, "spc_default"))?.id).toBe("spc_default");
    expect((await resolveSpaceRef(db, "default"))?.id).toBe("spc_default");
    expect((await resolveSpaceRef(db, "work"))?.id).toBe("spc_work");
    expect(await resolveSpaceRef(db, "board")).toBeNull();
    expect(await resolveSpaceRef(db, "missing")).toBeNull();
  });

  it("MCP_TOKEN bound to one Space returns -32004 for a different space argument", async () => {
    const db = await migratedDb();
    const registry = new McpToolRegistry();
    registry.register({
      name: "notes",
      tools: [
        {
          name: "list_notes",
          description: "list",
          inputSchema: { type: "object", properties: { space: { type: "string" } } },
          handler: async () => ({ text: "ok" }),
        },
      ],
    });
    const handler = createMcpHttpHandler({
      registry,
      keyStore: new ApiKeyStore(db),
      staticToken: "mcp-token-space-bound",
      staticTokenSpace: "spc_work",
    });

    const denied = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer mcp-token-space-bound",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_notes", arguments: { space: "spc_default" } },
        }),
      }),
    );
    const deniedJson = (await denied.json()) as { error?: { code: number; message: string } };
    expect(deniedJson.error).toEqual({ code: -32004, message: "Not found." });

    const deniedSlug = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer mcp-token-space-bound",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "list_notes", arguments: { space: "default" } },
        }),
      }),
    );
    const deniedSlugJson = (await deniedSlug.json()) as { error?: { code: number; message: string } };
    expect(deniedSlugJson.error).toEqual({ code: -32004, message: "Not found." });

    const allowed = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer mcp-token-space-bound",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "list_notes", arguments: { space: "spc_work" } },
        }),
      }),
    );
    const allowedJson = (await allowed.json()) as { result?: { content: { text: string }[] } };
    expect(allowedJson.result?.content[0]?.text).toBe("ok");
  });

  it("a normal key that passes another Space receives -32004", async () => {
    const db = await migratedDb();
    const keys = new ApiKeyStore(db);
    const created = await keys.createKey({ label: "work-bot" });
    await db.query("update mcp_keys set space_id = 'spc_work' where id = $1", [created.key.id]);
    const registry = new McpToolRegistry();
    registry.register({
      name: "notes",
      tools: [
        {
          name: "list_notes",
          description: "list",
          inputSchema: { type: "object", properties: {} },
          handler: async () => ({ text: "ok" }),
        },
      ],
    });
    const handler = createMcpHttpHandler({ registry, keyStore: keys });
    const res = await handler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${created.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "list_notes", arguments: { space: DEFAULT_SPACE_ID } },
        }),
      }),
    );
    const json = (await res.json()) as { error?: { code: number; message: string } };
    expect(json.error).toEqual({ code: -32004, message: "Not found." });
  });

  it("binds an OAuth authorization code and access token to the consent Space", async () => {
    const db = await migratedDb();
    const oauth = new OAuthStore(db);
    const client = await oauth.registerClient({
      clientName: "Space Client",
      redirectUris: ["http://localhost:9999/callback"],
    });
    const verifier = "verifier-string-that-is-at-least-43-characters-long-123456";
    const challenge = sha256Base64Url(verifier);

    const code = await runWithSpace("spc_work", () =>
      oauth.createAuthorizationCode({
        clientId: client.clientId,
        userId: "alice",
        redirectUri: "http://localhost:9999/callback",
        codeChallenge: challenge,
      }),
    );
    const storedCode = await db.query<{ space_id: string }>("select space_id from mcp_oauth_codes");
    expect(storedCode.rows[0]?.space_id).toBe("spc_work");

    const tokenRes = await oauth.exchangeAuthorizationCode({
      code,
      clientId: client.clientId,
      redirectUri: "http://localhost:9999/callback",
      codeVerifier: verifier,
    });
    const verified = await oauth.verifyAccessToken(tokenRes.access_token);
    expect(verified?.spaceId).toBe("spc_work");
    const storedToken = await db.query<{ space_id: string }>("select space_id from mcp_oauth_tokens");
    expect(storedToken.rows[0]?.space_id).toBe("spc_work");
  });
});
