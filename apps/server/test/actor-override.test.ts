import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start() {
  const instance = await createOpenMcpApp({
    pgliteDataDir: "memory://",
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("bound key actor override", () => {
  it("returns 403 actor_override_forbidden on REST and MCP claim, assign, and comment", async () => {
    const instance = await start();
    const alfred = await instance.notesStore.createMember({ name: "Alfred", handle: "alfred", kind: "bot" });
    const other = await instance.notesStore.createMember({ name: "Roob", handle: "roob", kind: "user" });
    const bound = await instance.keyStore.createKey({ label: "alfred-key", memberId: alfred.id });
    const created = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ title: "Actor card", kind: "task", body: "claim me" }),
    });
    const noteId = (await created.json() as { note: { id: string } }).note.id;
    const keyHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${bound.token}`,
      "x-open-mcp-space": "spc_default",
    };

    const restClaim = await instance.app.request(`http://127.0.0.1/api/board/${noteId}`, {
      method: "PATCH",
      headers: keyHeaders,
      body: JSON.stringify({ status: "claimed", actor_id: other.id }),
    });
    expect(restClaim.status).toBe(403);
    expect(await restClaim.json()).toMatchObject({ code: "actor_override_forbidden" });

    const restAssign = await instance.app.request(`http://127.0.0.1/api/board/${noteId}`, {
      method: "PATCH",
      headers: keyHeaders,
      body: JSON.stringify({ assigned_to: "roob", actor: "roob" }),
    });
    expect(restAssign.status).toBe(403);

    const restComment = await instance.app.request(`http://127.0.0.1/api/board/${noteId}/comment`, {
      method: "POST",
      headers: keyHeaders,
      body: JSON.stringify({ comment: "nope", actor_id: other.id }),
    });
    expect(restComment.status).toBe(403);

    async function mcp(name: string, args: Record<string, unknown>) {
      const res = await instance.app.request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bound.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      return await res.json() as { error?: { code: number; data?: { code?: string } } };
    }

    expect((await mcp("claim", { id: noteId, actor_id: other.id })).error).toMatchObject({
      code: -32003,
      data: { code: "actor_override_forbidden" },
    });
    expect((await mcp("update_note", { id: noteId, assigned_to: "roob", actor: "roob" })).error?.data?.code).toBe("actor_override_forbidden");
    expect((await mcp("add_comment", { id: noteId, comment: "nope", actor_id: other.id })).error?.data?.code).toBe("actor_override_forbidden");

    const adminClaim = await instance.app.request(`http://127.0.0.1/api/board/${noteId}`, {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://127.0.0.1", "If-Match": `"${(await instance.notesStore.getNoteById(noteId))?.version}"` }),
      body: JSON.stringify({ status: "claimed", actor_id: other.id }),
    });
    expect(adminClaim.status).toBe(200);
  });
});
