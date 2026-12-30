import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import {
  DEFAULT_SPACE_ID,
  WORK_SPACE_ID,
  seedIsolatedSpaces,
} from "./spaces-fixture.js";

const DEFAULT_SECRET = "unique-default-token";
const WORK_SECRET = "unique-work-token";
const SHARED_PROJECT = "Shared Project";
const SHARED_HANDLE = "shared-handle";
const SHARED_NAME = "Shared Name";
const DAILY_DAY = "2026-04-02";
const SQL_LEAK = /foreign key|constraint|violates|duplicate key|unique constraint|invalid input syntax|insert or update|board_notes_|note_hooks_|directory_members_/i;

describe("Alfred second isolation review for Spaces", () => {
  let instance: OpenMcpAppInstance;
  let ids: Awaited<ReturnType<typeof seedIsolatedSpaces>>;
  let defaultKeyToken: string;
  let workKeyToken: string;
  let defaultSharedMemberId = "";
  let workSharedMemberId = "";
  let defaultDailyId = "";
  let workClaimHandleId = "";
  let workClaimNameId = "";

  beforeAll(async () => {
    process.env.OPEN_MCP_SLA_SWEEP_MS = "0";
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    ids = await seedIsolatedSpaces(instance.db);

    await instance.db.query(
      `insert into projects (id, name, slug, description, space_id)
       values ('project-default-shared', $1, 'shared-project', '', 'spc_default'),
              ('project-work-shared', $1, 'shared-project', '', $2)`,
      [SHARED_PROJECT, WORK_SPACE_ID],
    );
    await instance.db.query(
      `update board_notes set project = $1, project_id = 'project-default-shared' where id = $2`,
      [SHARED_PROJECT, ids.defaultNoteId],
    );
    await instance.db.query(
      `update board_notes set project = $1, project_id = 'project-work-shared' where id = $2`,
      [SHARED_PROJECT, ids.workNoteId],
    );

    const defaultMember = await rest("/api/directory", {
      space: DEFAULT_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ name: SHARED_NAME, handle: SHARED_HANDLE, kind: "user" }),
    });
    const workMember = await rest("/api/directory", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({ name: SHARED_NAME, handle: SHARED_HANDLE, kind: "user" }),
    });
    defaultSharedMemberId = (defaultMember.body.member as { id: string }).id;
    workSharedMemberId = (workMember.body.member as { id: string }).id;

    const defaultDaily = await mcp(
      (await mintKey("default-daily", DEFAULT_SPACE_ID)).token,
      "open_daily_note",
      { day: DAILY_DAY },
    );
    defaultDailyId = /id: ([^\n]+)/.exec(defaultDaily.body.result?.content?.[0]?.text ?? "")?.[1] ?? "";

    const workHandleNote = await rest("/api/board", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        title: "Work claimed by shared handle",
        kind: "task",
        claimedBy: SHARED_HANDLE,
      }),
    });
    const workNameNote = await rest("/api/board", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        title: "Work claimed by shared name",
        kind: "task",
        claimedBy: SHARED_NAME,
      }),
    });
    workClaimHandleId = (workHandleNote.body.note as { id: string }).id;
    workClaimNameId = (workNameNote.body.note as { id: string }).id;
    await instance.db.query("update board_notes set claimed_by = $2 where id = $1", [workClaimHandleId, SHARED_HANDLE]);
    await instance.db.query("update board_notes set claimed_by = $2 where id = $1", [workClaimNameId, SHARED_NAME]);

    const defaultKey = await mintKey("default-review-2", DEFAULT_SPACE_ID);
    const workKey = await mintKey("work-review-2", WORK_SPACE_ID);
    defaultKeyToken = defaultKey.token;
    workKeyToken = workKey.token;
  });

  afterAll(async () => {
    await instance.close();
  });

  async function mintKey(label: string, spaceId: string) {
    const created = await instance.keyStore.createKey({ label });
    await instance.db.query("update mcp_keys set space_id = $1 where id = $2", [spaceId, created.key.id]);
    return created;
  }

  async function rest(path: string, init: RequestInit & { space?: string | null } = {}) {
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
    expect(JSON.stringify(body)).not.toMatch(SQL_LEAK);
  }

  function mcpText(result: Awaited<ReturnType<typeof mcp>>): string {
    return result.body.error?.message ?? result.body.result?.content?.[0]?.text ?? "";
  }

  it("renaming a project in Space A leaves Space B notes with the same project name untouched", async () => {
    const projects = await rest("/api/projects", { space: DEFAULT_SPACE_ID });
    const shared = (projects.body.projects as { id: string; version: number }[]).find((row) => row.id === "project-default-shared");
    const renamed = await rest("/api/projects/project-default-shared", {
      space: DEFAULT_SPACE_ID,
      method: "PATCH",
      headers: { "If-Match": `"${shared?.version ?? 1}"` },
      body: JSON.stringify({ name: "Renamed Default Project" }),
    });
    expect(renamed.res.status).toBe(200);

    const workNote = await instance.db.query<{ project: string; project_id: string | null }>(
      "select project, project_id from board_notes where id = $1",
      [ids.workNoteId],
    );
    expect(workNote.rows[0]).toMatchObject({ project: SHARED_PROJECT, project_id: "project-work-shared" });

    const defaultNote = await instance.db.query<{ project: string }>(
      "select project from board_notes where id = $1",
      [ids.defaultNoteId],
    );
    expect(defaultNote.rows[0]?.project).toBe("Renamed Default Project");
  });

  it("updating a hook by id from another Space returns 404 / -32004 and leaves the hook unchanged", async () => {
    const before = await instance.db.query<{ name: string; url: string }>(
      "select name, url from note_hooks where id = $1",
      [ids.defaultHookId],
    );

    const restUpdate = await rest("/api/hooks", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        id: ids.defaultHookId,
        name: "Hijacked default hook",
        url: "https://example.com/hijacked",
      }),
    });
    expectNotFound(restUpdate.res.status, restUpdate.body);

    const writeKeyUpdate = await mcp(workKeyToken, "create_global_webhook", {
      id: ids.defaultHookId,
      name: "Hijacked default hook",
      url: "https://example.com/hijacked",
    });
    expect(writeKeyUpdate.body.error?.code).toBe(-32003);
    expect(writeKeyUpdate.body.error?.data?.code).toBe("admin_required");

    const mcpUpdate = await mcp(TEST_ADMIN_PASSWORD, "create_global_webhook", {
      id: ids.defaultHookId,
      name: "Hijacked default hook",
      url: "https://example.com/hijacked",
      space: WORK_SPACE_ID,
    });
    expect(mcpUpdate.body.error).toEqual({ code: -32004, message: "Not found." });

    const after = await instance.db.query<{ name: string; url: string }>(
      "select name, url from note_hooks where id = $1",
      [ids.defaultHookId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it("openDailyNote in Work does not return Default's daily note", async () => {
    expect(defaultDailyId).toBeTruthy();
    const opened = await mcp(workKeyToken, "open_daily_note", { day: DAILY_DAY });
    const text = mcpText(opened);
    expect(opened.body.error).toBeUndefined();
    expect(text).not.toContain(defaultDailyId);
    expect(text).not.toContain(DEFAULT_SECRET);

    const workDaily = await instance.db.query<{ id: string; space_id: string }>(
      "select id, space_id from board_notes where daily_on = $1 and space_id = $2",
      [DAILY_DAY, WORK_SPACE_ID],
    );
    expect(workDaily.rows).toHaveLength(1);
    expect(workDaily.rows[0]?.id).not.toBe(defaultDailyId);
    expect(text).toContain(workDaily.rows[0]!.id);
  });

  it("deleting a member in A does not clear claimed_by on B notes with the same handle or name", async () => {
    const members = await rest("/api/directory", { space: DEFAULT_SPACE_ID });
    const sharedMember = (members.body.members as { id: string; version: number }[]).find((row) => row.id === defaultSharedMemberId);
    const deleted = await rest(`/api/directory/${defaultSharedMemberId}`, {
      space: DEFAULT_SPACE_ID,
      method: "DELETE",
      headers: { "If-Match": `"${sharedMember?.version ?? 1}"` },
    });
    expect(deleted.res.status).toBe(200);

    const handleNote = await instance.db.query<{ claimed_by: string }>(
      "select claimed_by from board_notes where id = $1",
      [workClaimHandleId],
    );
    const nameNote = await instance.db.query<{ claimed_by: string }>(
      "select claimed_by from board_notes where id = $1",
      [workClaimNameId],
    );
    expect(handleNote.rows[0]?.claimed_by).toBe(SHARED_HANDLE);
    expect(nameNote.rows[0]?.claimed_by).toBe(SHARED_NAME);

    const workMember = await instance.db.query("select id from directory_members where id = $1", [workSharedMemberId]);
    expect(workMember.rows).toHaveLength(1);
  });

  it("GET /api/keys events stay in the current Space and MCP tool-call rows carry the caller Space", async () => {
    const listedDefault = await mcp(defaultKeyToken, "list_projects", {});
    expect(listedDefault.body.error).toBeUndefined();
    const listedWork = await mcp(workKeyToken, "list_projects", {});
    expect(listedWork.body.error).toBeUndefined();

    const workEvents = await instance.db.query<{ space_id: string | null; kind: string; tool: string }>(
      `select space_id, kind, tool from mcp_key_events
        where kind = 'tool_call' and tool = 'list_projects'
        order by at desc`,
    );
    const workCall = workEvents.rows.find((row) => row.space_id === WORK_SPACE_ID);
    expect(workCall).toBeTruthy();
    expect(workEvents.rows.some((row) => row.space_id === DEFAULT_SPACE_ID)).toBe(true);
    expect(workEvents.rows.every((row) => row.space_id === DEFAULT_SPACE_ID || row.space_id === WORK_SPACE_ID)).toBe(true);

    const defaultList = await rest("/api/keys", { space: DEFAULT_SPACE_ID });
    const workList = await rest("/api/keys", { space: WORK_SPACE_ID });
    const defaultEvents = (defaultList.body.events as { keyId?: string; key_id?: string; spaceId?: string; space_id?: string }[]) ?? [];
    const workListed = (workList.body.events as { keyId?: string; key_id?: string }[]) ?? [];
    const defaultKeyIds = new Set(
      ((defaultList.body.keys as { id: string }[]) ?? []).map((row) => row.id),
    );
    const workKeyIds = new Set(((workList.body.keys as { id: string }[]) ?? []).map((row) => row.id));
    for (const event of defaultEvents) {
      const keyId = event.keyId ?? event.key_id ?? "";
      if (keyId) expect(workKeyIds.has(keyId)).toBe(false);
    }
    for (const event of workListed) {
      const keyId = event.keyId ?? event.key_id ?? "";
      if (keyId) expect(defaultKeyIds.has(keyId)).toBe(false);
    }
  });

  it("importing an id from another Space returns a clean record-id-already-exists error", async () => {
    const restImport = await rest("/api/board/import", {
      space: WORK_SPACE_ID,
      method: "POST",
      body: JSON.stringify({
        notes: [
          {
            id: ids.defaultNoteId,
            title: "Hijack default id",
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(restImport.res.status).toBeGreaterThanOrEqual(400);
    expect(restImport.text.toLowerCase()).toContain("import_id_exists");
    expect(restImport.text).not.toMatch(SQL_LEAK);

    const writeKeyImport = await mcp(workKeyToken, "import_board", {
      notes: [
        {
          id: ids.defaultNoteId,
          title: "Hijack default id via MCP",
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    expect(writeKeyImport.body.error?.code).toBe(-32003);
    expect(writeKeyImport.body.error?.data?.code).toBe("admin_required");

    const mcpImport = await mcp(TEST_ADMIN_PASSWORD, "import_board", {
      space: WORK_SPACE_ID,
      notes: [
        {
          id: ids.defaultNoteId,
          title: "Hijack default id via MCP",
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    const text = mcpText(mcpImport);
    expect(text.toLowerCase()).toMatch(/record id already exists|import_id_exists/);
    expect(text).not.toMatch(SQL_LEAK);

    const original = await instance.db.query<{ title: string; space_id: string }>(
      "select title, space_id from board_notes where id = $1",
      [ids.defaultNoteId],
    );
    expect(original.rows[0]).toMatchObject({ title: "Default isolation", space_id: DEFAULT_SPACE_ID });
  });

  it("a cross-Space assignee or caller given by handle or name returns -32004 / 404", async () => {
    const restAssignee = await rest(`/api/board/${ids.workNoteId}`, {
      space: WORK_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ assignedTo: "default-bot" }),
    });
    expectNotFound(restAssignee.res.status, restAssignee.body);

    const restCaller = await rest(`/api/board/${ids.workNoteId}`, {
      space: WORK_SPACE_ID,
      method: "PATCH",
      body: JSON.stringify({ caller: "Default Bot" }),
    });
    expectNotFound(restCaller.res.status, restCaller.body);

    const mcpAssignee = await mcp(workKeyToken, "update_note", {
      id: ids.workNoteId,
      assigned_to: "default-bot",
    });
    expect(mcpAssignee.body.error).toEqual({ code: -32004, message: "Not found." });

    const mcpCaller = await mcp(workKeyToken, "update_note", {
      id: ids.workNoteId,
      caller: "Default Bot",
    });
    expect(mcpCaller.body.error).toEqual({ code: -32004, message: "Not found." });

    const row = await instance.db.query<{ assigned_to_id: string | null; caller_id: string | null }>(
      "select assigned_to_id, caller_id from board_notes where id = $1",
      [ids.workNoteId],
    );
    expect(row.rows[0]?.assigned_to_id).toBe(ids.workMemberId);
    expect(row.rows[0]?.caller_id).toBe(ids.workMemberId);
  });

  it("walks MCP tools and REST routes for projects, labels, groups, members, hooks, and daily notes", async () => {
    const defaultSnapshot = {
      project: await instance.db.query("select name, slug from projects where id = 'project-default-shared'"),
      note: await instance.db.query("select title, project, tags, assigned_to_id, caller_id from board_notes where id = $1", [
        ids.defaultNoteId,
      ]),
      group: await instance.db.query("select name from assignment_groups where id = $1", [ids.defaultGroupId]),
      member: await instance.db.query("select name, handle, role from directory_members where id = $1", [ids.defaultMemberId]),
      hook: await instance.db.query("select name, url from note_hooks where id = $1", [ids.defaultHookId]),
      daily: await instance.db.query("select id, title, space_id from board_notes where id = $1", [defaultDailyId]),
    };

    const listTools: { name: string; args?: Record<string, unknown> }[] = [
      { name: "list_projects" },
      { name: "list_groups" },
      { name: "list_directory" },
      { name: "list_global_webhooks" },
      { name: "list_notes" },
      { name: "search_notes", args: { query: "Default isolation" } },
    ];
    for (const tool of listTools) {
      const result = await mcp(workKeyToken, tool.name, tool.args ?? {});
      const text = mcpText(result);
      expect(text, tool.name).not.toContain(ids.defaultNoteId);
      expect(text, tool.name).not.toContain(DEFAULT_SECRET);
      expect(text, tool.name).not.toContain(ids.defaultProjectId);
      expect(text, tool.name).not.toContain(ids.defaultGroupId);
      expect(text, tool.name).not.toContain(ids.defaultMemberId);
      expect(text, tool.name).not.toContain(ids.defaultHookId);
      expect(text, tool.name).not.toContain("Default isolation");
      expect(text, tool.name).not.toContain("Default Bot");
      expect(text, tool.name).not.toContain("Default hook");
    }

    const writeKeyUpdate = await mcp(workKeyToken, "update_project", {
      id: "project-default-shared",
      name: "Hijacked project",
    });
    expect(writeKeyUpdate.body.error?.code).toBe(-32003);
    expect(writeKeyUpdate.body.error?.data?.code).toBe("admin_required");

    const adminUpdate = await mcp(TEST_ADMIN_PASSWORD, "update_project", {
      id: "project-default-shared",
      name: "Hijacked project",
      space: WORK_SPACE_ID,
    });
    expect(adminUpdate.body.error, "update_project").toEqual({ code: -32004, message: "Not found." });
    expect(JSON.stringify(adminUpdate.body), "update_project").not.toMatch(SQL_LEAK);

    const foreignMutations: { name: string; args: Record<string, unknown> }[] = [
      { name: "set_project", args: { id: ids.defaultNoteId, project: "Work Inbox" } },
      { name: "set_tags", args: { id: ids.defaultNoteId, tags: ["hijacked-label"] } },
      { name: "list_group_members", args: { id: ids.defaultGroupId } },
    ];
    for (const tool of foreignMutations) {
      const result = await mcp(workKeyToken, tool.name, tool.args);
      expect(result.body.error, tool.name).toEqual({ code: -32004, message: "Not found." });
      expect(JSON.stringify(result.body), tool.name).not.toMatch(SQL_LEAK);
    }

    const adminForeign: { name: string; args: Record<string, unknown> }[] = [
      { name: "archive_project", args: { id: "project-default-shared", space: WORK_SPACE_ID } },
      { name: "update_group", args: { id: ids.defaultGroupId, name: "Hijacked group", space: WORK_SPACE_ID } },
      { name: "delete_group", args: { id: ids.defaultGroupId, space: WORK_SPACE_ID } },
      { name: "add_group_member", args: { id: ids.defaultGroupId, member: ids.workMemberId, space: WORK_SPACE_ID } },
      { name: "remove_group_member", args: { id: ids.defaultGroupId, member: ids.defaultMemberId, space: WORK_SPACE_ID } },
      { name: "test_group_webhook", args: { id: ids.defaultGroupId, space: WORK_SPACE_ID } },
      { name: "update_directory_member", args: { id: ids.defaultMemberId, role: "hijacked", space: WORK_SPACE_ID } },
      { name: "preview_delete_directory_member", args: { id: ids.defaultMemberId, space: WORK_SPACE_ID } },
      { name: "delete_directory_member", args: { id: ids.defaultMemberId, space: WORK_SPACE_ID } },
      { name: "test_directory_webhook", args: { id: ids.defaultMemberId, space: WORK_SPACE_ID } },
      { name: "create_global_webhook", args: { id: ids.defaultHookId, name: "Hijacked hook", url: "https://example.com/hijack", space: WORK_SPACE_ID } },
      { name: "delete_global_webhook", args: { id: ids.defaultHookId, space: WORK_SPACE_ID } },
      { name: "test_global_webhook", args: { id: ids.defaultHookId, space: WORK_SPACE_ID } },
    ];
    for (const tool of adminForeign) {
      const denied = await mcp(workKeyToken, tool.name, tool.args);
      expect(denied.body.error?.code, tool.name).toBe(-32003);
      expect(denied.body.error?.data?.code, tool.name).toBe("admin_required");
      const result = await mcp(TEST_ADMIN_PASSWORD, tool.name, tool.args);
      expect(result.body.error, tool.name).toEqual({ code: -32004, message: "Not found." });
      expect(JSON.stringify(result.body), tool.name).not.toMatch(SQL_LEAK);
    }

    const restLists = [
      "/api/projects",
      "/api/groups",
      "/api/directory",
      "/api/hooks",
      "/api/board",
    ];
    for (const path of restLists) {
      const listed = await rest(path, { space: WORK_SPACE_ID });
      expect(listed.res.status, path).toBe(200);
      expect(listed.text, path).not.toContain(DEFAULT_SECRET);
      expect(listed.text, path).not.toContain(ids.defaultProjectId);
      expect(listed.text, path).not.toContain(ids.defaultGroupId);
      expect(listed.text, path).not.toContain(ids.defaultMemberId);
      expect(listed.text, path).not.toContain(ids.defaultHookId);
      expect(listed.text, path).not.toContain("Default isolation");
    }

    const restMutations: { name: string; path: string; init: RequestInit }[] = [
      { name: "PATCH project", path: "/api/projects/project-default-shared", init: { method: "PATCH", body: JSON.stringify({ name: "Hijacked project" }) } },
      { name: "archive project", path: "/api/projects/project-default-shared/archive", init: { method: "POST", body: "{}" } },
      { name: "PATCH group", path: `/api/groups/${ids.defaultGroupId}`, init: { method: "PATCH", body: JSON.stringify({ name: "Hijacked group" }) } },
      { name: "DELETE group", path: `/api/groups/${ids.defaultGroupId}`, init: { method: "DELETE" } },
      { name: "GET group members", path: `/api/groups/${ids.defaultGroupId}/members`, init: { method: "GET" } },
      { name: "POST group member", path: `/api/groups/${ids.defaultGroupId}/members`, init: { method: "POST", body: JSON.stringify({ memberId: ids.workMemberId }) } },
      { name: "PATCH member", path: `/api/directory/${ids.defaultMemberId}`, init: { method: "PATCH", body: JSON.stringify({ role: "hijacked" }) } },
      { name: "DELETE member", path: `/api/directory/${ids.defaultMemberId}`, init: { method: "DELETE" } },
      { name: "POST hook update", path: "/api/hooks", init: { method: "POST", body: JSON.stringify({ id: ids.defaultHookId, name: "Hijacked hook", url: "https://example.com/hijack" }) } },
      { name: "DELETE hook", path: `/api/hooks/${ids.defaultHookId}`, init: { method: "DELETE" } },
      { name: "PATCH note tags", path: `/api/board/${ids.defaultNoteId}`, init: { method: "PATCH", body: JSON.stringify({ tags: ["hijacked-label"] }) } },
      { name: "PATCH note project", path: `/api/board/${ids.defaultNoteId}`, init: { method: "PATCH", body: JSON.stringify({ project: "Work Inbox" }) } },
    ];
    for (const route of restMutations) {
      const result = await rest(route.path, { space: WORK_SPACE_ID, ...route.init });
      expectNotFound(result.res.status, result.body);
    }

    const after = {
      project: await instance.db.query("select name, slug from projects where id = 'project-default-shared'"),
      note: await instance.db.query("select title, project, tags, assigned_to_id, caller_id from board_notes where id = $1", [
        ids.defaultNoteId,
      ]),
      group: await instance.db.query("select name from assignment_groups where id = $1", [ids.defaultGroupId]),
      member: await instance.db.query("select name, handle, role from directory_members where id = $1", [ids.defaultMemberId]),
      hook: await instance.db.query("select name, url from note_hooks where id = $1", [ids.defaultHookId]),
      daily: await instance.db.query("select id, title, space_id from board_notes where id = $1", [defaultDailyId]),
    };
    expect(after).toEqual(defaultSnapshot);
  });
});
