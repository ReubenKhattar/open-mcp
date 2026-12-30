import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import {
  DEFAULT_SPACE_ID,
  WORK_SPACE_ID,
  WORK_SPACE_SLUG,
  seedIsolatedSpaces,
} from "./spaces-fixture.js";

const MCP_TOKEN = "mcp-token-bound-to-work-space";

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

describe("Space isolation on REST, MCP, SSE, search, counts, and sweeps", () => {
  let instance: OpenMcpAppInstance;
  let ids: Awaited<ReturnType<typeof seedIsolatedSpaces>>;
  let defaultKeyToken: string;
  let workKeyToken: string;

  beforeAll(async () => {
    process.env.OPEN_MCP_SLA_SWEEP_MS = "0";
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
      staticToken: MCP_TOKEN,
      mcpTokenSpace: WORK_SPACE_ID,
    });
    ids = await seedIsolatedSpaces(instance.db);
    const defaultKey = await instance.keyStore.createKey({ label: "default-agent" });
    const workKey = await instance.keyStore.createKey({ label: "work-agent" });
    defaultKeyToken = defaultKey.token;
    workKeyToken = workKey.token;
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [
      DEFAULT_SPACE_ID,
      defaultKey.key.id,
    ]);
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [
      WORK_SPACE_ID,
      workKey.key.id,
    ]);
  });

  afterAll(async () => {
    await instance.close();
  });

  async function rest(
    path: string,
    init: RequestInit & { space?: string | null } = {},
  ) {
    const { space, ...restInit } = init;
    const headers: Record<string, string> = {
      ...adminHeaders(),
      ...(restInit.headers as Record<string, string> | undefined),
    };
    if (space) headers["X-Open-MCP-Space"] = space;
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...restInit,
      headers,
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      body = { raw: text };
    }
    return { res, body, text };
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
        error?: { code: number; message: string; data?: { code?: string } };
      },
    };
  }

  function expectNotFound(status: number, body: Record<string, unknown>) {
    expect(status).toBe(404);
    expect(body).toEqual({ error: "not_found", code: "not_found" });
    expect(JSON.stringify(body)).not.toMatch(/another Space|other space|spc_work|Work isolation/i);
  }

  it("lists the default Space and keeps Add Space disabled", async () => {
    const listed = await rest("/api/spaces");
    expect(listed.res.status).toBe(200);
    const spaces = listed.body.spaces as { id: string; slug: string }[];
    expect(spaces.some((space) => space.id === DEFAULT_SPACE_ID && space.slug === "default")).toBe(true);
    expect(listed.body.addSpaceEnabled).toBe(false);
    const created = await rest("/api/spaces", {
      method: "POST",
      body: JSON.stringify({ name: "Nope", slug: "nope" }),
    });
    expect(created.res.status).toBe(403);
    expect(created.body.code).toBe("add_space_disabled");
  });

  it("default-Space adapter keeps the old UI working when no Space header is sent", async () => {
    const listed = await rest("/api/board");
    expect(listed.res.status).toBe(200);
    const notes = listed.body.notes as { id: string; title: string }[];
    expect(notes.some((note) => note.id === ids.defaultNoteId)).toBe(true);
  });

  it("Space-scoped admin REST without X-Open-MCP-Space uses the default-Space adapter", async () => {
    // PR 2 keeps the current UI working: a missing header resolves to spc_default.
    // PR 8 removes the adapter and then a missing header returns space_required.
    const missing = await rest("/api/directory");
    expect(missing.res.status).toBe(200);
    const memberIds = (missing.body.members as { id: string }[]).map((row) => row.id);
    expect(memberIds).toContain(ids.defaultMemberId);
    expect(memberIds).not.toContain(ids.workMemberId);
  });

  it("GET /api/spaces and GET /api/settings stay Board-wide without a Space header", async () => {
    const spaces = await rest("/api/spaces");
    const settings = await rest("/api/settings");
    expect(spaces.res.status).toBe(200);
    expect(settings.res.status).toBe(200);
  });

  it("unknown Space header returns 404 not_found", async () => {
    const missing = await rest("/api/board", { space: "spc_missing" });
    expectNotFound(missing.res.status, missing.body);
  });

  it("X-Open-MCP-Space board is rejected on non-audit routes with 404 not_found", async () => {
    const denied = await rest("/api/board", { space: "board" });
    expectNotFound(denied.res.status, denied.body);
  });

  it("lists only the requested Space for records, members, groups, projects, hooks, keys, deliveries, and changes", async () => {
    const board = await rest("/api/board", { space: WORK_SPACE_ID });
    const notes = board.body.notes as { id: string }[];
    expect(notes.map((note) => note.id)).toContain(ids.workNoteId);
    expect(notes.map((note) => note.id)).not.toContain(ids.defaultNoteId);

    const members = await rest("/api/directory", { space: WORK_SPACE_SLUG });
    const memberIds = (members.body.members as { id: string }[]).map((row) => row.id);
    expect(memberIds).toContain(ids.workMemberId);
    expect(memberIds).not.toContain(ids.defaultMemberId);

    const groups = await rest("/api/groups", { space: WORK_SPACE_ID });
    const groupIds = (groups.body.groups as { id: string }[]).map((row) => row.id);
    expect(groupIds).toContain(ids.workGroupId);
    expect(groupIds).not.toContain(ids.defaultGroupId);

    const projects = await rest("/api/projects", { space: WORK_SPACE_ID });
    const projectIds = (projects.body.projects as { id: string }[]).map((row) => row.id);
    expect(projectIds).toContain(ids.workProjectId);
    expect(projectIds).not.toContain(ids.defaultProjectId);

    const hooks = await rest("/api/hooks", { space: WORK_SPACE_ID });
    const hookIds = (hooks.body.hooks as { id: string }[]).map((row) => row.id);
    expect(hookIds).toContain(ids.workHookId);
    expect(hookIds).not.toContain(ids.defaultHookId);

    const keys = await rest("/api/keys", { space: WORK_SPACE_ID });
    const keyIds = (keys.body.keys as { id: string }[]).map((row) => row.id);
    expect(keyIds).toContain(ids.workKeyId);
    expect(keyIds).not.toContain(ids.defaultKeyId);

    const deliveries = await rest("/api/webhooks/deliveries", { space: WORK_SPACE_ID });
    const deliveryIds = (deliveries.body.deliveries as { id: string }[]).map((row) => row.id);
    expect(deliveryIds).toContain(ids.workDeliveryId);
    expect(deliveryIds).not.toContain(ids.defaultDeliveryId);

    const changes = await rest("/api/changes", { space: WORK_SPACE_ID });
    const changeText = JSON.stringify(changes.body);
    expect(changeText).toContain(ids.workNoteId);
    expect(changeText).not.toContain(ids.defaultNoteId);
  });

  const crossSpaceRoutes: { name: string; path: string; init?: RequestInit }[] = [
    { name: "GET /api/board/:id", path: `/api/board/${"WORK_NOTE"}` },
    { name: "PATCH /api/board/:id", path: `/api/board/${"WORK_NOTE"}`, init: { method: "PATCH", body: JSON.stringify({ title: "hijack" }) } },
    { name: "POST /api/board/:id/trash", path: `/api/board/${"WORK_NOTE"}/trash`, init: { method: "POST", body: "{}" } },
    { name: "POST /api/board/:id/restore", path: `/api/board/${"WORK_NOTE"}/restore`, init: { method: "POST", body: "{}" } },
    { name: "POST /api/board/:id/reopen", path: `/api/board/${"WORK_NOTE"}/reopen`, init: { method: "POST", body: "{}" } },
    { name: "POST /api/board/:id/comment", path: `/api/board/${"WORK_NOTE"}/comment`, init: { method: "POST", body: JSON.stringify({ body: "nope" }) } },
    { name: "GET /api/board/:id/activity", path: `/api/board/${"WORK_NOTE"}/activity` },
    { name: "GET /api/board/:id/links", path: `/api/board/${"WORK_NOTE"}/links` },
    { name: "GET /api/board/:id/subtasks", path: `/api/board/${"WORK_NOTE"}/subtasks` },
    { name: "POST /api/board/:id/links", path: `/api/board/${"WORK_NOTE"}/links`, init: { method: "POST", body: JSON.stringify({ toId: "note-default-iso", kind: "related_to" }) } },
    { name: "POST /api/board/:id/unlink", path: `/api/board/${"WORK_NOTE"}/unlink`, init: { method: "POST", body: JSON.stringify({ toId: "note-default-iso", kind: "related_to" }) } },
    { name: "PATCH /api/directory/:id", path: `/api/directory/${"WORK_MEMBER"}`, init: { method: "PATCH", body: JSON.stringify({ role: "x" }) } },
    { name: "GET /api/directory/:id/delete-preview", path: `/api/directory/${"WORK_MEMBER"}/delete-preview` },
    { name: "DELETE /api/directory/:id", path: `/api/directory/${"WORK_MEMBER"}`, init: { method: "DELETE" } },
    { name: "POST /api/directory/:id/ping", path: `/api/directory/${"WORK_MEMBER"}/ping`, init: { method: "POST", body: "{}" } },
    { name: "POST /api/directory/:id/test-webhook", path: `/api/directory/${"WORK_MEMBER"}/test-webhook`, init: { method: "POST", body: "{}" } },
    { name: "PATCH /api/groups/:id", path: `/api/groups/${"WORK_GROUP"}`, init: { method: "PATCH", body: JSON.stringify({ name: "x" }) } },
    { name: "DELETE /api/groups/:id", path: `/api/groups/${"WORK_GROUP"}`, init: { method: "DELETE" } },
    { name: "GET /api/groups/:id/members", path: `/api/groups/${"WORK_GROUP"}/members` },
    { name: "POST /api/groups/:id/members", path: `/api/groups/${"WORK_GROUP"}/members`, init: { method: "POST", body: JSON.stringify({ memberId: "member-default-iso" }) } },
    { name: "DELETE /api/groups/:id/members/:memberId", path: `/api/groups/${"WORK_GROUP"}/members/${"WORK_MEMBER"}`, init: { method: "DELETE" } },
    { name: "POST /api/groups/:id/test-webhook", path: `/api/groups/${"WORK_GROUP"}/test-webhook`, init: { method: "POST", body: "{}" } },
    { name: "PATCH /api/projects/:id", path: `/api/projects/${"WORK_PROJECT"}`, init: { method: "PATCH", body: JSON.stringify({ name: "x" }) } },
    { name: "POST /api/projects/:id/archive", path: `/api/projects/${"WORK_PROJECT"}/archive`, init: { method: "POST", body: "{}" } },
    { name: "PATCH /api/keys/:id", path: `/api/keys/${"WORK_KEY"}`, init: { method: "PATCH", body: JSON.stringify({ note: "x" }) } },
    { name: "POST /api/keys/:id/revoke", path: `/api/keys/${"WORK_KEY"}/revoke`, init: { method: "POST", body: "{}" } },
    { name: "DELETE /api/hooks/:id", path: `/api/hooks/${"WORK_HOOK"}`, init: { method: "DELETE" } },
    { name: "POST /api/hooks/:id/test", path: `/api/hooks/${"WORK_HOOK"}/test`, init: { method: "POST", body: "{}" } },
    { name: "POST /api/webhooks/deliveries/:id/retry", path: `/api/webhooks/deliveries/${"WORK_DELIVERY"}/retry`, init: { method: "POST", body: "{}" } },
    { name: "POST /api/board/bulk", path: "/api/board/bulk", init: { method: "POST", body: JSON.stringify({ ids: ["note-work-iso"], status: "done" }) } },
  ];

  it("cross-Space ids return 404 not_found on every REST route", async () => {
    const replacements: Record<string, string> = {
      WORK_NOTE: ids.workNoteId,
      WORK_MEMBER: ids.workMemberId,
      WORK_GROUP: ids.workGroupId,
      WORK_PROJECT: ids.workProjectId,
      WORK_KEY: ids.workKeyId,
      WORK_HOOK: ids.workHookId,
      WORK_DELIVERY: ids.workDeliveryId,
    };
    for (const route of crossSpaceRoutes) {
      let path = route.path;
      for (const [token, value] of Object.entries(replacements)) {
        path = path.replace(token, value);
      }
      const result = await rest(path, { space: DEFAULT_SPACE_ID, ...(route.init ?? {}) });
      expect(result.res.status, route.name).toBe(404);
      expectNotFound(result.res.status, result.body);
    }
  });

  it("cross-Space assignee, group, project, parent, link, and watcher writes return 404 not_found", async () => {
    const assignee = await rest("/api/board", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Cross assignee", kind: "task", assigned_to_id: ids.workMemberId }),
    });
    expectNotFound(assignee.res.status, assignee.body);

    const group = await rest("/api/board", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Cross group", kind: "task", group_id: ids.workGroupId }),
    });
    expectNotFound(group.res.status, group.body);

    const project = await rest("/api/board", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Cross project", kind: "task", project: ids.workProjectId }),
    });
    expectNotFound(project.res.status, project.body);

    const parent = await rest("/api/board", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Cross parent", kind: "task", parent_id: ids.workNoteId }),
    });
    expectNotFound(parent.res.status, parent.body);

    const link = await rest(`/api/board/${ids.defaultNoteId}/links`, {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ toId: ids.workNoteId, kind: "related_to" }),
    });
    expectNotFound(link.res.status, link.body);

    const keyMember = await rest("/api/keys", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ label: "cross-member", memberId: ids.workMemberId }),
    });
    expectNotFound(keyMember.res.status, keyMember.body);
  });

  it("search_notes and list counts stay inside the caller Space", async () => {
    const workSearch = await mcp(workKeyToken, "search_notes", { query: "unique-default-token" });
    expect(workSearch.body.error ?? workSearch.body.result?.content?.[0]?.text).toBeTruthy();
    const workText = workSearch.body.result?.content?.[0]?.text ?? "";
    expect(workText).not.toContain("Default isolation");
    expect(workText).not.toContain(ids.defaultNoteId);

    const defaultSearch = await mcp(defaultKeyToken, "search_notes", { query: "unique-work-token" });
    const defaultText = defaultSearch.body.result?.content?.[0]?.text ?? "";
    expect(defaultText).not.toContain("Work isolation");

    const listed = await mcp(workKeyToken, "list_notes", {});
    const listText = listed.body.result?.content?.[0]?.text ?? "";
    expect(listText).toContain("Work isolation");
    expect(listText).not.toContain("Default isolation");

    const projects = await mcp(workKeyToken, "list_projects", {});
    const projectText = projects.body.result?.content?.[0]?.text ?? "";
    expect(projectText).toContain("Work Inbox");
    expect(projectText).not.toContain("Default Inbox");
  });

  it("cross-Space MCP ids return -32004 Not found.", async () => {
    const tools: { name: string; args: Record<string, unknown> }[] = [
      { name: "get_note", args: { id: ids.defaultNoteId } },
      { name: "read_note", args: { name: ids.defaultNoteId } },
      { name: "update_note", args: { id: ids.defaultNoteId, title: "hijack" } },
      { name: "append_to_note", args: { id: ids.defaultNoteId, text: "hijack" } },
      { name: "claim", args: { id: ids.defaultNoteId } },
      { name: "complete", args: { id: ids.defaultNoteId } },
      { name: "add_comment", args: { id: ids.defaultNoteId, body: "nope" } },
      { name: "delete_note", args: { id: ids.defaultNoteId } },
      { name: "restore_note", args: { id: ids.defaultNoteId } },
      { name: "list_activity", args: { id: ids.defaultNoteId } },
      { name: "list_record_links", args: { id: ids.defaultNoteId } },
      { name: "list_subtasks", args: { id: ids.defaultNoteId } },
      { name: "link_records", args: { from_id: ids.workNoteId, to_id: ids.defaultNoteId, kind: "related_to" } },
      { name: "add_watcher", args: { id: ids.workNoteId, member: ids.defaultMemberId } },
      { name: "list_group_members", args: { group: ids.defaultGroupId } },
    ];
    for (const tool of tools) {
      const result = await mcp(workKeyToken, tool.name, tool.args);
      expect(result.body.error, tool.name).toEqual({ code: -32004, message: "Not found." });
    }
  });

  it("a key that passes another space receives -32004", async () => {
    const result = await mcp(workKeyToken, "list_notes", { space: DEFAULT_SPACE_ID });
    expect(result.body.error).toEqual({ code: -32004, message: "Not found." });
  });

  it("MCP_TOKEN bound to Work cannot read the default Space", async () => {
    const listed = await mcp(MCP_TOKEN, "list_notes", {});
    const text = listed.body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("Work isolation");
    expect(text).not.toContain("Default isolation");

    const foreign = await mcp(MCP_TOKEN, "get_note", { id: ids.defaultNoteId });
    expect(foreign.body.error).toEqual({ code: -32004, message: "Not found." });

    const otherSpace = await mcp(MCP_TOKEN, "list_notes", { space: "default" });
    expect(otherSpace.body.error).toEqual({ code: -32004, message: "Not found." });
  });

  it("MCP without a space argument stays on the credential Space", async () => {
    // PR 2 does not add ADMIN_TOKEN MCP auth. A bound MCP_TOKEN with no space
    // argument uses its own Space. Admin MCP space_required lands with later auth work.
    const listed = await mcp(MCP_TOKEN, "list_directory", {});
    const text = listed.body.result?.content?.[0]?.text ?? "";
    expect(listed.res.status).toBe(200);
    expect(text).toContain("work-bot");
    expect(text).not.toContain("default-bot");
  });

  it("SSE for one Space does not emit the other Space's record events", async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const res = await instance.app.request("http://127.0.0.1:3000/api/events", {
      signal: controller.signal,
      headers: { ...adminHeaders(), "X-Open-MCP-Space": DEFAULT_SPACE_ID },
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const read = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value?: undefined }>((resolve) =>
            setTimeout(() => resolve({ done: true }), 400),
          ),
        ]);
        if (read.done) break;
        if (read.value) events.push(decoder.decode(read.value));
      }
    })();

    const created = await rest("/api/board", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ title: "Work SSE card", kind: "task", body: "live-work" }),
    });
    const workEventId = (created.body.note as { id?: string } | undefined)?.id ?? "";
    await pump;
    controller.abort();
    const joined = events.join("");
    expect(joined).not.toContain("Work SSE card");
    if (workEventId) expect(joined).not.toContain(workEventId);
  });

  it("overdue sweep only escalates records in the requested Space", async () => {
    const swept = await rest("/api/board/sweep-overdue", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: "{}",
    });
    expect(swept.res.status).toBe(200);
    const recordIds = (swept.body.recordIds as string[] | undefined) ?? [];
    expect(recordIds).toContain(ids.workNoteId);
    expect(recordIds).not.toContain(ids.defaultNoteId);

    const defaultRow = await instance.db.query<{ due_escalated_at: string | null }>(
      "select due_escalated_at from board_notes where id = $1",
      [ids.defaultNoteId],
    );
    expect(defaultRow.rows[0]?.due_escalated_at).toBeFalsy();
  });

  it("OAuth consent names the Space and binds the issued token to that Space", async () => {
    const register = await instance.app.request("http://127.0.0.1:3000/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Work OAuth",
        redirect_uris: ["http://localhost:9999/callback"],
      }),
    });
    const client = (await register.json()) as { client_id: string };
    const verifier = "verifier-string-that-is-at-least-43-characters-long-123456";
    const challenge = sha256Base64Url(verifier);
    const page = await instance.app.request(
      `http://127.0.0.1:3000/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent("http://localhost:9999/callback")}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz`,
    );
    const html = await page.text();
    expect(html).toMatch(/Space/);
    expect(html).toMatch(/Default|Work/);

    const approve = await instance.app.request("http://127.0.0.1:3000/oauth/authorize", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://127.0.0.1:3000" },
      body: new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: "http://localhost:9999/callback",
        state: "xyz",
        code_challenge: challenge,
        user_id: "alice",
        password: TEST_ADMIN_PASSWORD,
        space: WORK_SPACE_ID,
      }),
      redirect: "manual",
    });
    expect([302, 303]).toContain(approve.status);
    const location = approve.headers.get("location") ?? "";
    const code = new URL(location).searchParams.get("code");
    expect(code).toBeTruthy();

    const tokenRes = await instance.app.request("http://127.0.0.1:3000/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        client_id: client.client_id,
        redirect_uri: "http://localhost:9999/callback",
        code_verifier: verifier,
      }),
    });
    const tokenJson = (await tokenRes.json()) as { access_token: string };
    const listed = await mcp(tokenJson.access_token, "list_notes", {});
    const text = listed.body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("Work isolation");
    expect(text).not.toContain("Default isolation");
  });

  it("POST /api/board/:id/copy moves a redacted copy into the target Space", async () => {
    const copy = await rest(`/api/board/${ids.defaultNoteId}/copy`, {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ target_space_id: WORK_SPACE_ID }),
    });
    expect([200, 201]).toContain(copy.res.status);
    const copied = copy.body.note as { id: string; title: string; assignedToId?: string; assigned_to_id?: string };
    expect(copied.id).not.toBe(ids.defaultNoteId);
    expect(copied.title).toBe("Default isolation");
    expect(copied.assignedToId || copied.assigned_to_id || "").toBe("");

    const inWork = await rest(`/api/board/${copied.id}`, { space: WORK_SPACE_ID });
    expect(inWork.res.status).toBe(200);
    const stillDefault = await rest(`/api/board/${ids.defaultNoteId}`, { space: DEFAULT_SPACE_ID });
    expect(stillDefault.res.status).toBe(200);

    const foreign = await rest(`/api/board/${ids.workNoteId}/copy`, {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ target_space_id: WORK_SPACE_ID }),
    });
    expectNotFound(foreign.res.status, foreign.body);

    const missingTarget = await rest(`/api/board/${ids.defaultNoteId}/copy`, {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ target_space_id: "spc_missing" }),
    });
    expectNotFound(missingTarget.res.status, missingTarget.body);
  });

  it("REST PATCH resolves claimedBy inside the current Space and 404s a foreign handle", async () => {
    const note = await rest(`/api/board/${ids.defaultNoteId}`, { space: DEFAULT_SPACE_ID });
    const version = (note.body.note as { version: number; claimedBy: string }).version;
    const before = (note.body.note as { claimedBy: string }).claimedBy;
    const patched = await rest(`/api/board/${ids.defaultNoteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      headers: { "If-Match": `"${version}"` },
      body: JSON.stringify({ claimedBy: "work-bot" }),
    });
    expectNotFound(patched.res.status, patched.body);
    const after = await rest(`/api/board/${ids.defaultNoteId}`, { space: DEFAULT_SPACE_ID });
    expect((after.body.note as { claimedBy: string }).claimedBy).toBe(before);
    expect((after.body.note as { version: number }).version).toBe(version);

    const local = await rest(`/api/board/${ids.defaultNoteId}`, {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      headers: { "If-Match": `"${version}"` },
      body: JSON.stringify({ claimedBy: "default-bot" }),
    });
    expect(local.res.status).toBe(200);
    expect((local.body.note as { claimedBy: string }).claimedBy).toBe("Default Bot");
  });
});
