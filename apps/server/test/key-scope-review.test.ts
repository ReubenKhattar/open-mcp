import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mcpScopeFor } from "@open-mcp/core";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import {
  adminJson,
  createKey,
  keyJson,
  mcpCall,
  seedWorkSpace,
  startScopeApp,
  WORK_SPACE_ID,
} from "./key-scope-helpers.js";

const HIDDEN_TITLE = "payroll secret zebra";
const TITLE_VARIANTS = [HIDDEN_TITLE, "ZEBRA", "Payroll", "payrol secret zebra"];

function leaksHidden(payload: unknown, hiddenId: string): boolean {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return text.includes(hiddenId) || text.toLowerCase().includes(HIDDEN_TITLE);
}

function expectMcpNotFound(
  result: { body: { error?: { code?: number; message?: string } }; text: string },
  hiddenId: string,
  label = "",
) {
  expect(result.body.error?.code, label).toBe(-32004);
  expect(result.body.error?.message, label).toBe("Not found.");
  expect(leaksHidden(result.body, hiddenId), label).toBe(false);
  expect(leaksHidden(result.text, hiddenId), label).toBe(false);
}

async function collectSse(
  instance: OpenMcpAppInstance,
  token: string,
  during: () => Promise<void>,
): Promise<string> {
  const controller = new AbortController();
  const stream = await instance.app.request("http://127.0.0.1:3000/api/events", {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  expect(stream.status).toBe(200);
  const reader = stream.body?.getReader();
  const chunks: string[] = [];
  const read = (async () => {
    if (!reader) return;
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value, { stream: true }));
    }
  })();
  await during();
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, 700))]);
  controller.abort();
  return chunks.join("");
}

describe("Alfred review: hidden titles, links, SSE, and scope admin", () => {
  let instance: OpenMcpAppInstance;
  let visibleProjectId: string;
  let hiddenProjectId: string;
  let visibleId: string;
  let hiddenId: string;
  let memberHandle: string;
  let projectToken: string;
  let pubToken: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    await seedWorkSpace(instance);

    const visibleProject = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Visible Work" }),
    });
    visibleProjectId = (visibleProject.body.project as { id: string }).id;
    const hiddenProject = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Hidden Work" }),
    });
    hiddenProjectId = (hiddenProject.body.project as { id: string }).id;

    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "pub" }) });
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "payroll" }) });

    const member = await adminJson(instance, "/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "Review Bot", handle: "review-bot", kind: "bot" }),
    });
    memberHandle = String((member.body.member as { handle?: string } | undefined)?.handle ?? "review-bot");

    const visible = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Visible review record",
        body: "in scope",
        project: "Visible Work",
        tags: ["pub"],
        kind: "task",
      }),
    });
    visibleId = (visible.body.note as { id: string }).id;

    const hidden = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: HIDDEN_TITLE,
        body: "classified payroll body",
        project: "Hidden Work",
        tags: ["payroll"],
        kind: "task",
        audience: "payroll",
      }),
    });
    hiddenId = (hidden.body.note as { id: string }).id;

    projectToken = (await createKey(instance, {
      label: "project-restricted-review",
      projectIds: [visibleProjectId],
    })).token;
    pubToken = (await createKey(instance, {
      label: "pub-only-review",
      labelNames: ["pub"],
    })).token;
  });

  afterAll(async () => {
    await instance.close();
  });

  it("hides the secret record from both restricted keys", async () => {
    for (const token of [projectToken, pubToken]) {
      const hidden = await keyJson(instance, token, `/api/board/${hiddenId}`);
      expect(hidden.res.status).toBe(404);
      expect(hidden.body).toEqual({ error: "not_found", code: "not_found" });
    }
  });

  it("rejects claim, complete, comment, add_to_named_note, add_watcher, and list_activity by every title variant", async () => {
    const tools: { name: string; args: (title: string) => Record<string, unknown> }[] = [
      { name: "claim", args: (title) => ({ name: title, actor: "review-bot" }) },
      { name: "complete", args: (title) => ({ name: title, note: "should not land" }) },
      { name: "add_comment", args: (title) => ({ id: title, comment: "should not land" }) },
      { name: "add_to_named_note", args: (title) => ({ name: title, text: "should not land" }) },
      { name: "add_watcher", args: (title) => ({ id: title, member: memberHandle }) },
      { name: "list_activity", args: (title) => ({ id: title }) },
    ];

    for (const token of [projectToken, pubToken]) {
      for (const title of TITLE_VARIANTS) {
        for (const tool of tools) {
          const result = await mcpCall(instance, token, tool.name, tool.args(title));
          expectMcpNotFound(result, hiddenId, `${tool.name} ${title}`);
        }
      }
    }

    const after = await adminJson(instance, `/api/board/${hiddenId}`);
    const note = after.body.note as {
      status: string;
      claimedBy: string;
      body: string;
      watchers?: { handle: string }[];
    };
    expect(note.status).not.toBe("claimed");
    expect(note.status).not.toBe("done");
    expect(note.claimedBy || "").toBe("");
    expect(note.body).not.toContain("should not land");
    expect((note.watchers ?? []).map((watcher) => watcher.handle)).not.toContain(memberHandle);
  });

  it("does not let add_to_named_note create a record outside the key scope", async () => {
    const created = await mcpCall(instance, projectToken, "add_to_named_note", {
      name: "brand new hidden payroll note",
      text: "should stay in scope or be rejected",
      project: "Hidden Work",
    });
    expect(created.body.error?.code === -32003 || created.body.error?.code === -32004).toBe(true);
    expect(leaksHidden(created.body, hiddenId)).toBe(false);

    const listed = await adminJson(instance, "/api/board");
    const notes = (listed.body.notes as { title: string; project: string }[]) ?? [];
    expect(notes.some((note) => note.title === "brand new hidden payroll note")).toBe(false);

    const pubCreated = await mcpCall(instance, pubToken, "add_to_named_note", {
      name: "brand new unlabeled note",
      text: "no pub label",
      project: "Visible Work",
    });
    if (!pubCreated.body.error) {
      const board = await adminJson(instance, "/api/board");
      const match = ((board.body.notes as { title: string; tags: string[] }[]) ?? [])
        .find((note) => note.title === "brand new unlabeled note");
      expect(match?.tags ?? []).toContain("pub");
    } else {
      expect(pubCreated.body.error.code === -32003 || pubCreated.body.error.code === -32004).toBe(true);
    }
  });

  it("returns 404 before writing a REST link or unlink that touches a hidden record", async () => {
    const linkFromVisible = await keyJson(instance, projectToken, `/api/board/${visibleId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "related_to" }),
    });
    expect(linkFromVisible.res.status).toBe(404);
    expect(linkFromVisible.body).toEqual({ error: "not_found", code: "not_found" });
    expect(leaksHidden(linkFromVisible.body, hiddenId)).toBe(false);

    const linkFromHidden = await keyJson(instance, projectToken, `/api/board/${hiddenId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: visibleId, kind: "related_to" }),
    });
    expect(linkFromHidden.res.status).toBe(404);
    expect(linkFromHidden.body).toEqual({ error: "not_found", code: "not_found" });

    await adminJson(instance, `/api/board/${visibleId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "blocked_by" }),
    });
    const unlinkVisible = await keyJson(instance, projectToken, `/api/board/${visibleId}/unlink`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "blocked_by" }),
    });
    expect(unlinkVisible.res.status).toBe(404);
    expect(unlinkVisible.body).toEqual({ error: "not_found", code: "not_found" });

    const unlinkHidden = await keyJson(instance, projectToken, `/api/board/${hiddenId}/unlink`, {
      method: "POST",
      body: JSON.stringify({ toId: visibleId, kind: "blocked_by" }),
    });
    expect(unlinkHidden.res.status).toBe(404);

    const adminLinks = await adminJson(instance, `/api/board/${visibleId}/links`);
    const related = ((adminLinks.body.relatedTo as { id: string }[]) ?? []).map((item) => item.id);
    expect(related).not.toContain(hiddenId);
    const blocked = ((adminLinks.body.blockedBy as { id: string }[]) ?? []).map((item) => item.id);
    expect(blocked).toContain(hiddenId);
  });

  it("returns 404 when parent_id, related_to, or blocked_by points at a hidden id", async () => {
    await adminJson(instance, `/api/board/${visibleId}/unlink`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "blocked_by" }),
    });
    const mcpCreateParent = await mcpCall(instance, projectToken, "create_note", {
      title: "child of hidden parent",
      project: "Visible Work",
      tags: ["pub"],
      parent_id: hiddenId,
    });
    expectMcpNotFound(mcpCreateParent, hiddenId);

    const mcpCreateRelated = await mcpCall(instance, projectToken, "create_note", {
      title: "related to hidden",
      project: "Visible Work",
      tags: ["pub"],
      related_to: [hiddenId],
    });
    expectMcpNotFound(mcpCreateRelated, hiddenId);

    const mcpCreateBlocked = await mcpCall(instance, projectToken, "create_note", {
      title: "blocked by hidden",
      project: "Visible Work",
      tags: ["pub"],
      blocked_by: [hiddenId],
    });
    expectMcpNotFound(mcpCreateBlocked, hiddenId);

    const mcpUpdate = await mcpCall(instance, projectToken, "update_note", {
      id: visibleId,
      parent_id: hiddenId,
      related_to: [hiddenId],
      blocked_by: [hiddenId],
    });
    expectMcpNotFound(mcpUpdate, hiddenId);

    const restCreate = await keyJson(instance, projectToken, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "rest child of hidden",
        project: "Visible Work",
        tags: ["pub"],
        parent_id: hiddenId,
        related_to: [hiddenId],
        blocked_by: [hiddenId],
      }),
    });
    expect(restCreate.res.status).toBe(404);
    expect(restCreate.body).toEqual({ error: "not_found", code: "not_found" });
    expect(leaksHidden(restCreate.body, hiddenId)).toBe(false);

    const restPatch = await keyJson(instance, projectToken, `/api/board/${visibleId}`, {
      method: "PATCH",
      body: JSON.stringify({
        parent_id: hiddenId,
        related_to: [hiddenId],
        blocked_by: [hiddenId],
      }),
    });
    expect(restPatch.res.status).toBe(404);
    expect(restPatch.body).toEqual({ error: "not_found", code: "not_found" });
    expect(leaksHidden(restPatch.body, hiddenId)).toBe(false);

    const visible = await adminJson(instance, `/api/board/${visibleId}`);
    const note = visible.body.note as { parentId?: string; relatedTo?: { id: string }[]; blockedBy?: { id: string }[] };
    expect(note.parentId || "").not.toBe(hiddenId);
    expect((note.relatedTo ?? []).map((item) => item.id)).not.toContain(hiddenId);
    expect((note.blockedBy ?? []).map((item) => item.id)).not.toContain(hiddenId);

    const board = await adminJson(instance, "/api/board");
    const titles = ((board.body.notes as { title: string }[]) ?? []).map((item) => item.title);
    expect(titles).not.toContain("child of hidden parent");
    expect(titles).not.toContain("related to hidden");
    expect(titles).not.toContain("blocked by hidden");
    expect(titles).not.toContain("rest child of hidden");
  });

  it("hides hidden related_to ids and subtask counts from MCP get_note", async () => {
    await adminJson(instance, `/api/board/${visibleId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "related_to" }),
    });
    const hiddenChild = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "hidden child of visible",
        project: "Hidden Work",
        tags: ["payroll"],
        parentId: visibleId,
      }),
    });
    const hiddenChildId = (hiddenChild.body.note as { id: string }).id;

    const got = await mcpCall(instance, projectToken, "get_note", { id: visibleId });
    expect(got.body.error).toBeUndefined();
    expect(got.text).not.toContain(hiddenId);
    expect(got.text.toLowerCase()).not.toContain(HIDDEN_TITLE);
    expect(got.text).not.toContain(hiddenChildId);
    expect(got.text).not.toMatch(/subtasks:\s*[1-9]/);
  });

  it("sends a Work key only Work events and drops record-less events for a restricted key", async () => {
    const workKey = await adminJson(instance, "/api/keys", {
      method: "POST",
      space: WORK_SPACE_ID,
      body: JSON.stringify({ label: "work-events-review" }),
    });
    expect(workKey.res.status).toBe(201);
    const workToken = String(workKey.body.token);

    let defaultEventId = "";
    let workEventId = "";
    const workStream = await collectSse(instance, workToken, async () => {
      const createdDefault = await adminJson(instance, "/api/board", {
        method: "POST",
        body: JSON.stringify({ title: "default event unique-default-sse", tags: ["pub"] }),
      });
      defaultEventId = String((createdDefault.body.note as { id?: string } | undefined)?.id ?? "");
      const createdWork = await adminJson(instance, "/api/board", {
        method: "POST",
        space: WORK_SPACE_ID,
        body: JSON.stringify({ title: "work event unique-work-sse", tags: ["pub"] }),
      });
      workEventId = String((createdWork.body.note as { id?: string } | undefined)?.id ?? "");
    });
    expect(workEventId).toBeTruthy();
    expect(workStream).toContain(workEventId);
    expect(workStream).toContain(WORK_SPACE_ID);
    expect(workStream).not.toContain(defaultEventId);
    expect(workStream).not.toContain("unique-default-sse");

    const restrictedStream = await collectSse(instance, projectToken, async () => {
      await adminJson(instance, "/api/keys", {
        method: "POST",
        body: JSON.stringify({ label: "sse-keys-event" }),
      });
      await adminJson(instance, `/api/board/${hiddenId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: HIDDEN_TITLE }),
      });
      await adminJson(instance, `/api/board/${visibleId}`, {
        method: "PATCH",
        body: JSON.stringify({ body: "visible sse body" }),
      });
    });
    expect(restrictedStream).toContain(visibleId);
    expect(restrictedStream).not.toContain(hiddenId);
    expect(restrictedStream.toLowerCase()).not.toContain(HIDDEN_TITLE);
    expect(restrictedStream).not.toMatch(/"type":"keys"/);
  });

  it("stores labelNames in lowercase", async () => {
    const created = await createKey(instance, {
      label: "mixed-case-labels",
      labelNames: ["Pub", "PAYROLL"],
    });
    expect(created.key.labelNames).toEqual(["pub", "payroll"]);

    const patched = await adminJson(instance, `/api/keys/${created.id}`, {
      method: "PATCH",
      body: JSON.stringify({ labelNames: ["Pub"] }),
    });
    expect(patched.res.status).toBe(200);
    expect((patched.body.key as { labelNames: string[] }).labelNames).toEqual(["pub"]);

    const visible = await keyJson(instance, created.token, `/api/board/${visibleId}`);
    expect(visible.res.status).toBe(200);
  });

  it("clears audience when deleteLabel removes that label", async () => {
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "ops-audience" }) });
    const noted = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "audience record",
        project: "Visible Work",
        tags: ["pub"],
        audience: "ops-audience",
      }),
    });
    const noteId = (noted.body.note as { id: string }).id;
    const deleted = await adminJson(instance, "/api/labels/ops-audience", { method: "DELETE" });
    expect(deleted.res.status).toBe(200);
    const after = await adminJson(instance, `/api/board/${noteId}`);
    expect((after.body.note as { audience: string }).audience).toBe("");
  });

  it("denies a registered tool that has no scope entry", async () => {
    const missing = instance.registry.listDescriptors()
      .map((tool) => tool.name)
      .filter((name) => !mcpScopeFor(name));
    expect(missing).toEqual([]);
    for (const name of missing) {
      const denied = await mcpCall(instance, projectToken, name, {});
      expect(denied.body.error?.code, name).toBe(-32003);
      expect(denied.body.error?.data?.code, name).toBe("admin_required");
    }

    const handler = readFileSync(resolve(process.cwd(), "packages/mcp-core/src/handler.ts"), "utf8");
    expect(handler.includes("registry.hasTool(toolName) ? null")).toBe(false);

    const unknown = await mcpCall(instance, projectToken, "not_a_real_tool", {});
    expect(unknown.body.error?.code).toBe(-32003);
    expect(unknown.body.error?.data?.code).toBe("admin_required");
  });

  it("writes the old and new scopes on a scope-change audit row", async () => {
    const created = await createKey(instance, {
      label: "audit-old-new",
      access: "write",
      projectIds: [],
      labelNames: [],
    });
    const patched = await adminJson(instance, `/api/keys/${created.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        access: "read",
        projectIds: [visibleProjectId],
        labelNames: ["pub"],
      }),
    });
    expect(patched.res.status).toBe(200);

    const audit = await adminJson(instance, "/api/audit");
    expect(audit.res.status).toBe(200);
    const rows = (audit.body.audit as { action: string; entity_id: string; summary: string }[]) ?? [];
    const row = rows.find((item) => item.entity_id === created.id && /scope change/i.test(item.action));
    expect(row).toBeTruthy();
    const summary = row?.summary ?? "";
    expect(summary).toMatch(/write/i);
    expect(summary).toMatch(/read/i);
    expect(summary).toContain(visibleProjectId);
    expect(summary.toLowerCase()).toContain("pub");
  });
});
