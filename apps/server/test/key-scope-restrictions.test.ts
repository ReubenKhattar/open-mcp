import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import {
  adminJson,
  createKey,
  keyJson,
  mcpCall,
  noteIds,
  startScopeApp,
} from "./key-scope-helpers.js";

describe("project and label restriction leaks", () => {
  let instance: OpenMcpAppInstance;
  let projectId: string;
  let otherProjectId: string;
  let insideId: string;
  let outsideProjectId: string;
  let unlabeledId: string;
  let outsideLabelId: string;
  let childInsideId: string;
  let childOutsideId: string;
  let scopedToken: string;
  let labelToken: string;
  let projectToken: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    const scopedProject = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Scoped Work" }),
    });
    projectId = (scopedProject.body.project as { id: string }).id;
    const otherProject = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Other Work" }),
    });
    otherProjectId = (otherProject.body.project as { id: string }).id;

    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "alpha" }) });
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "beta" }) });

    const inside = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Inside scoped unique-inside-token",
        body: "visible unique-inside-token",
        project: "Scoped Work",
        tags: ["alpha"],
        kind: "task",
      }),
    });
    insideId = (inside.body.note as { id: string }).id;

    const outsideProject = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Outside project unique-outside-project",
        body: "hidden unique-outside-project",
        project: "Other Work",
        tags: ["alpha"],
        kind: "task",
      }),
    });
    outsideProjectId = (outsideProject.body.note as { id: string }).id;

    const unlabeled = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Unlabeled unique-unlabeled-token",
        body: "hidden unique-unlabeled-token",
        project: "Scoped Work",
        tags: [],
      }),
    });
    unlabeledId = (unlabeled.body.note as { id: string }).id;

    const outsideLabel = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Outside label unique-outside-label",
        body: "hidden unique-outside-label",
        project: "Scoped Work",
        tags: ["beta"],
      }),
    });
    outsideLabelId = (outsideLabel.body.note as { id: string }).id;

    const childInside = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Inside child",
        project: "Scoped Work",
        tags: ["alpha"],
        parentId: insideId,
      }),
    });
    childInsideId = (childInside.body.note as { id: string }).id;

    const childOutside = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Outside child unique-outside-child",
        project: "Other Work",
        tags: ["beta"],
        parentId: insideId,
      }),
    });
    childOutsideId = (childOutside.body.note as { id: string }).id;

    await adminJson(instance, `/api/board/${insideId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: outsideProjectId, kind: "related_to" }),
    });

    scopedToken = (await createKey(instance, {
      label: "scoped-both",
      projectIds: [projectId],
      labelNames: ["alpha"],
    })).token;
    labelToken = (await createKey(instance, { label: "label-only", labelNames: ["alpha"] })).token;
    projectToken = (await createKey(instance, { label: "project-only", projectIds: [projectId] })).token;
  });

  afterAll(async () => {
    await instance.close();
  });

  it("filters GET /api/board notes and nested link titles to the key scope", async () => {
    const listed = await keyJson(instance, scopedToken, "/api/board");
    expect(listed.res.status).toBe(200);
    const ids = noteIds(listed.body.notes);
    expect(ids).toContain(insideId);
    expect(ids).not.toContain(outsideProjectId);
    expect(ids).not.toContain(unlabeledId);
    expect(ids).not.toContain(outsideLabelId);
    expect(JSON.stringify(listed.body.notes)).not.toContain("unique-outside-project");
    expect(JSON.stringify(listed.body.notes)).not.toContain("unique-unlabeled-token");
    expect((listed.body.projects as { id: string }[]).map((project) => project.id)).toEqual([projectId]);
  });

  it("returns 404 not_found for out-of-scope record reads", async () => {
    for (const id of [outsideProjectId, unlabeledId, outsideLabelId]) {
      const hidden = await keyJson(instance, scopedToken, `/api/board/${id}`);
      expect(hidden.res.status, id).toBe(404);
      expect(hidden.body).toEqual({ error: "not_found", code: "not_found" });
    }
  });

  it("keeps search_notes inside the key scope", async () => {
    const search = await mcpCall(instance, scopedToken, "search_notes", { query: "unique-outside-project" });
    expect(search.text).toMatch(/No notes matched/);
    expect(search.text).not.toContain("Outside project");
  });

  it("keeps recall inside the key scope", async () => {
    const recall = await mcpCall(instance, scopedToken, "recall", { query: "unique-outside-label" });
    expect(recall.text).not.toContain("Outside label");
    expect(recall.text).not.toContain("unique-outside-label");
    expect(recall.text).not.toContain("unique-unlabeled-token");
  });

  it("keeps briefing inside the key scope", async () => {
    const briefing = await mcpCall(instance, scopedToken, "briefing");
    expect(briefing.text).not.toContain("unique-outside-project");
    expect(briefing.text).not.toContain("unique-unlabeled-token");
  });

  it("keeps open_tasks inside the key scope", async () => {
    const openTasks = await mcpCall(instance, scopedToken, "open_tasks");
    expect(openTasks.text).not.toContain("Outside project");
  });

  it("keeps pickup inside the key scope", async () => {
    const pickup = await mcpCall(instance, scopedToken, "pickup", { for: "nobody" });
    expect(pickup.text).not.toContain("Outside project");
  });

  it("returns not found when read_note looks up an out-of-scope title", async () => {
    const readByTitle = await mcpCall(instance, scopedToken, "read_note", { name: "Outside project unique-outside-project" });
    expect(readByTitle.text).not.toContain("unique-outside-project");
  });

  it("filters project counts so out-of-scope records are not counted", async () => {
    const projects = await mcpCall(instance, scopedToken, "list_projects");
    expect(projects.text).toContain("Scoped Work");
    expect(projects.text).not.toContain("Other Work");
    const scopedLine = projects.text.split("\n").find((line) => line.includes("Scoped Work")) ?? "";
    expect(scopedLine).toMatch(/notes: 2\b/);
  });

  it("filters GET /api/changes to records inside the key scope", async () => {
    const changes = await keyJson(instance, scopedToken, "/api/changes");
    const changeText = JSON.stringify(changes.body);
    expect(changeText).not.toContain(outsideProjectId);
    expect(changeText).not.toContain("unique-outside-project");
  });

  it("hides out-of-scope linked records and subtasks", async () => {
    const links = await keyJson(instance, scopedToken, `/api/board/${insideId}/links`);
    expect(links.res.status).toBe(200);
    expect(JSON.stringify(links.body)).not.toContain(outsideProjectId);
    expect(JSON.stringify(links.body)).not.toContain("unique-outside-project");

    const mcpLinks = await mcpCall(instance, scopedToken, "list_record_links", { id: insideId });
    expect(mcpLinks.text).not.toContain(outsideProjectId);

    const subtasks = await keyJson(instance, scopedToken, `/api/board/${insideId}/subtasks`);
    expect(noteIds(subtasks.body.notes)).toContain(childInsideId);
    expect(noteIds(subtasks.body.notes)).not.toContain(childOutsideId);

    const mcpSubtasks = await mcpCall(instance, scopedToken, "list_subtasks", { id: insideId });
    expect(mcpSubtasks.text).toContain(childInsideId);
    expect(mcpSubtasks.text).not.toContain(childOutsideId);
    expect(mcpSubtasks.text).not.toContain("unique-outside-child");
  });

  it("returns 404 when a restricted key comments on or reopens an out-of-scope record", async () => {
    const comment = await keyJson(instance, scopedToken, `/api/board/${outsideProjectId}/comment`, {
      method: "POST",
      body: JSON.stringify({ comment: "should not land" }),
    });
    expect(comment.res.status).toBe(404);
    expect(comment.body).toEqual({ error: "not_found", code: "not_found" });

    const reopen = await keyJson(instance, scopedToken, `/api/board/${outsideProjectId}/reopen`, {
      method: "POST",
      body: "{}",
    });
    expect(reopen.res.status).toBe(404);
    expect(reopen.body).toEqual({ error: "not_found", code: "not_found" });

    const bulk = await keyJson(instance, scopedToken, "/api/board/bulk", {
      method: "POST",
      body: JSON.stringify({ ids: [outsideProjectId], status: "done" }),
    });
    const after = await adminJson(instance, `/api/board/${outsideProjectId}`);
    expect((after.body.note as { status: string }).status).not.toBe("done");
    expect(JSON.stringify(bulk.body)).not.toContain("unique-outside-project");
  });

  it("treats a record with no labels as outside a label-restricted key", async () => {
    const hidden = await keyJson(instance, labelToken, `/api/board/${unlabeledId}`);
    expect(hidden.res.status).toBe(404);
    expect(hidden.body).toEqual({ error: "not_found", code: "not_found" });
    const listed = await keyJson(instance, labelToken, "/api/board");
    expect(noteIds(listed.body.notes)).not.toContain(unlabeledId);
  });

  it("does not leak out-of-scope records through SSE or conflict responses", async () => {
    const controller = new AbortController();
    const stream = await instance.app.request("http://127.0.0.1:3000/api/events", {
      headers: { authorization: `Bearer ${scopedToken}` },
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
        if (chunks.join("").includes(insideId) && chunks.join("").includes("hello")) break;
      }
    })();

    await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "SSE outside unique-sse-outside",
        project: "Other Work",
        tags: ["beta"],
      }),
    });
    const insideUpdate = await adminJson(instance, `/api/board/${insideId}`, {
      method: "PATCH",
      body: JSON.stringify({ title: "Inside scoped unique-inside-token updated" }),
    });
    expect(insideUpdate.res.status).toBe(200);
    await Promise.race([read, new Promise((resolve) => setTimeout(resolve, 800))]);
    controller.abort();
    const payload = chunks.join("");
    expect(payload).not.toContain("unique-sse-outside");
    expect(payload).toContain(insideId);

    const conflict = await keyJson(instance, scopedToken, `/api/board/${outsideProjectId}`, {
      method: "PATCH",
      headers: { "If-Match": "\"1\"" },
      body: JSON.stringify({ title: "probe" }),
    });
    expect(conflict.res.status).toBe(404);
    expect(conflict.body).toEqual({ error: "not_found", code: "not_found" });
    expect(JSON.stringify(conflict.body)).not.toContain("unique-outside-project");
    expect(conflict.body.current).toBeUndefined();
  });

  it("rejects creates and moves that would leave the key scope", async () => {
    const omittedProject = await keyJson(instance, projectToken, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Defaults into scoped project", tags: ["alpha"] }),
    });
    expect(omittedProject.res.status).toBe(201);
    expect((omittedProject.body.note as { project: string }).project).toBe("Scoped Work");

    const omittedLabels = await keyJson(instance, labelToken, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Defaults restricted labels", project: "Scoped Work" }),
    });
    expect(omittedLabels.res.status).toBe(201);
    expect((omittedLabels.body.note as { tags: string[] }).tags).toEqual(["alpha"]);

    const multi = await createKey(instance, {
      label: "two-projects",
      projectIds: [projectId, otherProjectId],
    });
    const missingProject = await keyJson(instance, multi.token, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Needs a project" }),
    });
    expect(missingProject.res.status).toBe(403);
    expect(missingProject.body).toMatchObject({ code: "scope_project" });

    const movedProject = await keyJson(instance, projectToken, `/api/board/${insideId}`, {
      method: "PATCH",
      body: JSON.stringify({ project: "Other Work" }),
    });
    expect(movedProject.res.status).toBe(403);
    expect(movedProject.body).toMatchObject({
      error: "This key cannot access that project.",
      code: "scope_project",
    });
    const afterProject = await adminJson(instance, `/api/board/${insideId}`);
    expect((afterProject.body.note as { project: string }).project).toBe("Scoped Work");

    const movedLabel = await keyJson(instance, labelToken, `/api/board/${insideId}`, {
      method: "PATCH",
      body: JSON.stringify({ tags: ["beta"] }),
    });
    expect(movedLabel.res.status).toBe(403);
    expect(movedLabel.body).toMatchObject({
      error: "This key cannot access that label.",
      code: "scope_label",
    });
    const afterLabel = await adminJson(instance, `/api/board/${insideId}`);
    expect((afterLabel.body.note as { tags: string[] }).tags).toContain("alpha");

    const mcpMove = await mcpCall(instance, projectToken, "set_project", {
      id: insideId,
      project: "Other Work",
    });
    expect(mcpMove.body.error?.code).toBe(-32003);
    expect(mcpMove.body.error?.data?.code).toBe("scope_project");
    const afterMcp = await adminJson(instance, `/api/board/${insideId}`);
    expect((afterMcp.body.note as { project: string }).project).toBe("Scoped Work");
  });

  it("does not widen access when a restricted label is renamed or deleted", async () => {
    const renamedKey = await createKey(instance, { label: "rename-watch", labelNames: ["alpha"] });
    const rename = await adminJson(instance, "/api/labels/alpha", {
      method: "PATCH",
      body: JSON.stringify({ name: "priority" }),
    });
    expect(rename.res.status).toBe(200);
    const afterRename = await keyJson(instance, renamedKey.token, `/api/board/${insideId}`);
    expect(afterRename.res.status).toBe(200);
    const listed = await adminJson(instance, "/api/keys");
    const key = (listed.body.keys as { id: string; labelNames: string[]; restrictionMode: string }[])
      .find((item) => item.id === renamedKey.id);
    expect(key?.labelNames).toEqual(["priority"]);
    expect(key?.restrictionMode).toBe("open");

    const lastLabelKey = await createKey(instance, { label: "last-label", labelNames: ["priority"] });
    const deleted = await adminJson(instance, "/api/labels/priority", { method: "DELETE" });
    expect(deleted.res.status).toBe(200);
    const afterDelete = await adminJson(instance, "/api/keys");
    const denied = (afterDelete.body.keys as { id: string; labelNames: string[]; restrictionMode: string }[])
      .find((item) => item.id === lastLabelKey.id);
    expect(denied?.labelNames).toEqual([]);
    expect(denied?.restrictionMode).toBe("deny_all");

    const board = await keyJson(instance, lastLabelKey.token, "/api/board");
    expect(noteIds(board.body.notes)).toEqual([]);
    const probe = await keyJson(instance, lastLabelKey.token, `/api/board/${insideId}`);
    expect(probe.res.status).toBe(404);
    const created = await keyJson(instance, lastLabelKey.token, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Should not widen" }),
    });
    expect(created.res.status).toBe(403);
  });

  it("rejects a restricted key creating a project and keeps deny_all empty", async () => {
    const createProject = await keyJson(instance, projectToken, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Nope" }),
    });
    expect(createProject.res.status).toBe(403);
    expect(createProject.body.code).toBe("admin_required");
  });
});
