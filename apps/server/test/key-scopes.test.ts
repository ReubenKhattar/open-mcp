import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("API key scopes", () => {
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
    return { res, body: await res.json() as Record<string, unknown> };
  }

  async function keyJson(token: string, path: string, init?: RequestInit) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(init?.headers ?? {}) },
    });
    return { res, body: await res.json() as Record<string, unknown> };
  }

  it("migrates new keys to write access and rejects a read-only write with scope_read_only", async () => {
    const created = await adminJson("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "reader", access: "read" }),
    });
    expect(created.res.status).toBe(201);
    const token = String(created.body.token);
    const write = await keyJson(token, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(write.res.status).toBe(403);
    expect(write.body).toMatchObject({ error: "This key is read-only.", code: "scope_read_only" });
  });

  it("rejects export with a write key as admin_required", async () => {
    const created = await adminJson("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "writer" }),
    });
    const token = String(created.body.token);
    const exported = await keyJson(token, "/api/board/export");
    expect(exported.res.status).toBe(403);
    expect(exported.body).toMatchObject({ error: "This action requires admin.", code: "admin_required" });
  });

  it("hides an out-of-scope record as not_found", async () => {
    const project = await adminJson("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Scoped" }),
    });
    const projectId = (project.body.project as { id: string }).id;
    const inside = await adminJson("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Inside", project: "Scoped", tags: ["alpha"] }),
    });
    const outside = await adminJson("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Outside", project: "Inbox", tags: ["beta"] }),
    });
    const created = await adminJson("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "scoped", projectIds: [projectId], labelNames: ["alpha"] }),
    });
    const token = String(created.body.token);
    const ok = await keyJson(token, `/api/board/${(inside.body.note as { id: string }).id}`);
    expect(ok.res.status).toBe(200);
    const hidden = await keyJson(token, `/api/board/${(outside.body.note as { id: string }).id}`);
    expect(hidden.res.status).toBe(404);
    expect(hidden.body).toMatchObject({ error: "not_found", code: "not_found" });
  });

  it("returns scope_read_only before admin_required for a read-only MCP claim", async () => {
    const created = await adminJson("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "mcp-reader", access: "read" }),
    });
    const token = String(created.body.token);
    const res = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "claim", arguments: { id: "missing" } },
      }),
    });
    const body = await res.json() as { error?: { code?: number; message?: string; data?: { code?: string } } };
    expect(body.error?.code).toBe(-32003);
    expect(body.error?.data?.code).toBe("scope_read_only");
  });
});
