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
  it("returns 403 actor_override_forbidden on every REST and MCP write that accepts an actor", async () => {
    const instance = await start();
    const defbot = await instance.notesStore.createMember({ name: "DefBot", handle: "defbot", kind: "bot" });
    const other = await instance.notesStore.createMember({ name: "Other Bot", handle: "otherbot", kind: "bot" });
    const bound = await instance.keyStore.createKey({ label: "defbot-key", memberId: defbot.id });
    const created = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ title: "Actor card", kind: "task", body: "claim me" }),
    });
    const note = (await created.json() as { note: { id: string; version: number } }).note;
    const second = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ title: "Link target", kind: "task", body: "link me" }),
    });
    const target = (await second.json() as { note: { id: string } }).note;
    const keyHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${bound.token}`,
      "x-open-mcp-space": "spc_default",
    };

    async function versionOf(id: string) {
      return (await instance.notesStore.getNoteById(id))?.version ?? 1;
    }

    const rest: Array<{ name: string; path: string; method: string; body: Record<string, unknown>; match?: boolean }> = [
      { name: "create", path: "/api/board", method: "POST", body: { title: "as other", actor_id: other.id } },
      { name: "create handle", path: "/api/board", method: "POST", body: { title: "as other", actor_handle: "otherbot" } },
      { name: "patch", path: `/api/board/${note.id}`, method: "PATCH", body: { title: "nope", actor: "otherbot" }, match: true },
      { name: "comment", path: `/api/board/${note.id}/comment`, method: "POST", body: { comment: "nope", actor_id: other.id }, match: true },
      { name: "reopen", path: `/api/board/${note.id}/reopen`, method: "POST", body: { actor_id: other.id }, match: true },
      { name: "trash", path: `/api/board/${note.id}/trash`, method: "POST", body: { actor_id: other.id }, match: true },
      { name: "restore", path: `/api/board/${note.id}/restore`, method: "POST", body: { actor_handle: "otherbot" }, match: true },
      { name: "link", path: `/api/board/${note.id}/links`, method: "POST", body: { to_id: target.id, kind: "related_to", actor_id: other.id }, match: true },
      { name: "unlink", path: `/api/board/${note.id}/unlink`, method: "POST", body: { to_id: target.id, kind: "related_to", actor: "otherbot" }, match: true },
      { name: "bulk", path: "/api/board/bulk", method: "POST", body: { ids: [note.id], status: "open", actor_id: other.id } },
    ];

    for (const item of rest) {
      const headers = { ...keyHeaders };
      if (item.match) headers["If-Match"] = `"${await versionOf(note.id)}"`;
      const res = await instance.app.request(`http://127.0.0.1${item.path}`, {
        method: item.method,
        headers,
        body: JSON.stringify(item.body),
      });
      expect(res.status, item.name).toBe(403);
      expect(await res.json(), item.name).toMatchObject({ code: "actor_override_forbidden" });
    }

    const group = await instance.notesStore.createGroup({ name: "Ops" });
    for (const path of [
      `/api/directory/${other.id}/test-webhook`,
      `/api/directory/${other.id}/ping`,
      `/api/groups/${group.id}/test-webhook`,
    ]) {
      const res = await instance.app.request(`http://127.0.0.1${path}`, {
        method: "POST",
        headers: keyHeaders,
        body: JSON.stringify({ actor_id: other.id }),
      });
      expect(res.status, path).toBe(403);
    }
    const deleted = await instance.app.request(`http://127.0.0.1/api/directory/${other.id}`, {
      method: "DELETE",
      headers: keyHeaders,
      body: JSON.stringify({ actor_id: other.id }),
    });
    expect(deleted.status).toBe(403);
    expect(await instance.notesStore.findMember(other.id)).toBeTruthy();

    async function mcp(name: string, args: Record<string, unknown>) {
      const res = await instance.app.request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bound.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      return await res.json() as { error?: { code: number; data?: { code?: string } }; result?: { isError?: boolean } };
    }

    const version = await versionOf(note.id);
    const tools: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: "create_note", args: { title: "as other", actor_id: other.id } },
      { name: "leave_handoff", args: { title: "handoff", body: "do it", assigned_to: "defbot", actor_handle: "otherbot" } },
      { name: "capture", args: { text: "captured", actor: "otherbot" } },
      { name: "add_to_named_note", args: { name: "Actor card", text: "more", actor_id: other.id, expected_version: version } },
      { name: "update_note", args: { id: note.id, title: "nope", actor: "otherbot", expected_version: version } },
      { name: "append_to_note", args: { id: note.id, text: "nope", actor_id: other.id, expected_version: version } },
      { name: "claim", args: { id: note.id, actor_id: other.id, expected_version: version } },
      { name: "complete", args: { name: note.id, actor: "otherbot", expected_version: version } },
      { name: "reopen_note", args: { id: note.id, actor_id: other.id, expected_version: version } },
      { name: "add_comment", args: { id: note.id, comment: "nope", actor_id: other.id, expected_version: version } },
      { name: "delete_note", args: { id: note.id, actor_id: other.id, expected_version: version } },
      { name: "restore_note", args: { id: note.id, actor_handle: "otherbot", expected_version: version } },
      { name: "add_watcher", args: { id: note.id, member: "defbot", actor_id: other.id, expected_version: version } },
      { name: "remove_watcher", args: { id: note.id, member: "defbot", actor: "otherbot", expected_version: version } },
      { name: "link_records", args: { from_id: note.id, to_id: target.id, kind: "related_to", actor_id: other.id, expected_version: version } },
      { name: "unlink_records", args: { from_id: note.id, to_id: target.id, kind: "related_to", actor: "otherbot", expected_version: version } },
    ];

    for (const tool of tools) {
      const result = await mcp(tool.name, tool.args);
      expect(result.error, tool.name).toMatchObject({
        code: -32003,
        data: { code: "actor_override_forbidden" },
      });
    }

    for (const tool of [
      { name: "delete_directory_member", args: { id: other.id, actor_id: other.id, expected_version: other.version } },
      { name: "test_directory_webhook", args: { id: other.id, actor: "otherbot" } },
      { name: "test_group_webhook", args: { id: group.id, actor_id: other.id } },
    ]) {
      const result = await mcp(tool.name, tool.args);
      expect(result.error?.code, tool.name).toBe(-32003);
    }

    const adminClaim = await instance.app.request(`http://127.0.0.1/api/board/${note.id}`, {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://127.0.0.1", "If-Match": `"${await versionOf(note.id)}"` }),
      body: JSON.stringify({ status: "claimed", actor_id: other.id }),
    });
    expect(adminClaim.status).toBe(200);
  });
});
