import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, sha256Hex } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("delete revoked API keys", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      hookSecret: "unit-test-secret-encryption-key-2026",
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  async function adminJson(path: string, init?: RequestInit) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...init,
      headers: { ...adminHeaders(), ...(init?.headers ?? {}) },
    });
    return { res, body: (await res.json()) as Record<string, unknown> };
  }

  async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
    const res = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    return {
      res,
      body: (await res.json()) as {
        result?: { content?: { text: string }[]; isError?: boolean };
        error?: { code: number; message: string };
      },
    };
  }

  async function createKey(label: string) {
    const created = await adminJson("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label }),
    });
    expect(created.res.status).toBe(201);
    return {
      id: (created.body.key as { id: string }).id,
      token: String(created.body.token),
      prefix: (created.body.key as { tokenPrefix: string }).tokenPrefix,
    };
  }

  it("refuses to delete an active key", async () => {
    const key = await createKey("still-active");
    const deleted = await adminJson(`/api/keys/${key.id}`, { method: "DELETE" });
    expect(deleted.res.status).toBe(409);
    expect(deleted.body.error).toBe("Revoke this key before deleting it.");

    const listed = await adminJson("/api/keys");
    const ids = ((listed.body.keys as { id: string }[]) ?? []).map((row) => row.id);
    expect(ids).toContain(key.id);

    const mcpDelete = await mcp(TEST_ADMIN_PASSWORD, "delete_api_key", {
      id: key.id,
      space: "spc_default",
    });
    expect(mcpDelete.body.result?.isError).toBe(true);
    expect(mcpDelete.body.result?.content?.[0]?.text).toMatch(/Revoke this key before deleting it/);
  });

  it("deletes a revoked key and keeps the denylist rejecting that token", async () => {
    const key = await createKey("retire-me");
    const revoked = await adminJson(`/api/keys/${key.id}/revoke`, { method: "POST", body: "{}" });
    expect(revoked.res.status).toBe(200);

    const deleted = await adminJson(`/api/keys/${key.id}`, { method: "DELETE" });
    expect(deleted.res.status).toBe(200);
    expect((deleted.body.key as { id: string }).id).toBe(key.id);

    const listed = await adminJson("/api/keys");
    const ids = ((listed.body.keys as { id: string }[]) ?? []).map((row) => row.id);
    expect(ids).not.toContain(key.id);

    const remaining = await instance.db.query("select id from mcp_keys where id = $1", [key.id]);
    expect(remaining.rows).toHaveLength(0);

    const rejected = await mcp(key.token, "list_notes", {});
    expect(rejected.res.status).toBe(401);

    await instance.db.query(
      `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, space_id, access, project_ids, label_names, restriction_mode)
       values ($1, 'retire-me', '', $2, $3, 'active', 'test', 'spc_default', 'write', '[]', '[]', 'open')`,
      [key.id, sha256Hex(key.token), key.prefix],
    );
    const stillDenied = await mcp(key.token, "list_notes", {});
    expect(stillDenied.res.status).toBe(401);

    const events = await adminJson("/api/keys");
    const kinds = ((events.body.events as { keyId: string; kind: string; keyLabel: string }[]) ?? [])
      .filter((event) => event.keyId === key.id)
      .map((event) => event.kind);
    expect(kinds).toContain("deleted");
    expect(
      ((events.body.events as { keyId: string; keyLabel: string }[]) ?? []).some(
        (event) => event.keyId === key.id && event.keyLabel === "retire-me",
      ),
    ).toBe(true);
  });

  it("lets the admin MCP tool delete a revoked key", async () => {
    const key = await createKey("mcp-retire");
    await adminJson(`/api/keys/${key.id}/revoke`, { method: "POST", body: "{}" });
    const deleted = await mcp(TEST_ADMIN_PASSWORD, "delete_api_key", {
      id: key.id,
      space: "spc_default",
    });
    expect(deleted.body.error).toBeUndefined();
    expect(deleted.body.result?.isError).toBeFalsy();
    expect(deleted.body.result?.content?.[0]?.text).toMatch(/Deleted revoked key mcp-retire/);

    const remaining = await instance.db.query("select id from mcp_keys where id = $1", [key.id]);
    expect(remaining.rows).toHaveLength(0);
    const rejected = await mcp(key.token, "list_notes", {});
    expect(rejected.res.status).toBe(401);
  });
});
