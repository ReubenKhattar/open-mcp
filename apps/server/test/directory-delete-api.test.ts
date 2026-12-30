import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("directory member delete REST and MCP", () => {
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

  async function json(path: string, init?: RequestInit) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...init,
      headers: { ...adminHeaders(), ...(init?.headers ?? {}) },
    });
    return { res, body: await res.json() as Record<string, unknown> };
  }

  it("requires admin credentials for preview and delete", async () => {
    const preview = await instance.app.request("http://127.0.0.1:3000/api/directory/missing/delete-preview");
    expect(preview.status).toBe(401);
    const del = await instance.app.request("http://127.0.0.1:3000/api/directory/missing", {
      method: "DELETE",
      headers: { origin: "http://127.0.0.1:3000" },
    });
    expect(del.status).toBe(401);
  });

  it("returns 404 for an unknown member and deletes through REST plus MCP", async () => {
    const missingPreview = await json("/api/directory/does-not-exist/delete-preview");
    expect(missingPreview.res.status).toBe(404);
    const missingDelete = await json("/api/directory/does-not-exist", { method: "DELETE" });
    expect(missingDelete.res.status).toBe(404);

    const created = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({
        name: "Rakazo Local Alfred",
        handle: "rakazo-local-alfred",
        kind: "bot",
        webhookUrl: "http://127.0.0.1:9/rakazo",
        webhookSecret: "never-return-this",
      }),
    });
    const member = created.body.member as { id: string };
    const preview = await json(`/api/directory/${member.id}/delete-preview`);
    expect(preview.res.status).toBe(200);
    expect((preview.body.preview as { webhookConfigured: boolean }).webhookConfigured).toBe(true);

    const deleted = await json(`/api/directory/${member.id}?revoke_keys=true`, { method: "DELETE", body: "{}" });
    expect(deleted.res.status).toBe(200);
    expect((deleted.body.deleted as { id: string }).id).toBe(member.id);

    const again = await json(`/api/directory/${member.id}`, { method: "DELETE" });
    expect(again.res.status).toBe(404);

    const mcpMember = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "MCP Delete Bot", handle: "mcp-delete-bot", kind: "bot" }),
    });
    const mcpId = (mcpMember.body.member as { id: string }).id;
    const key = await json("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "mcp-delete-bot", memberId: mcpId }),
    });
    const token = key.body.token as string;
    const previewCall = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_PASSWORD}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "preview_delete_directory_member", arguments: { handle: "mcp-delete-bot", space: "spc_default" } },
      }),
    });
    expect(previewCall.status).toBe(200);
    const previewJson = await previewCall.json() as { result?: { content?: { text?: string }[] } };
    expect(JSON.stringify(previewJson)).toContain("Delete preview");

    const deleteCall = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_PASSWORD}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "delete_directory_member", arguments: { handle: "mcp-delete-bot", revoke_keys: false, space: "spc_default" } },
      }),
    });
    expect(deleteCall.status).toBe(200);
    const listed = await json("/api/directory");
    const members = listed.body.members as { handle: string }[];
    expect(members.some((item) => item.handle === "mcp-delete-bot")).toBe(false);
  });
});
