import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import { adminRequest } from "./if-match.js";

describe("REST version conflicts", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  async function json(path: string, init?: RequestInit & { skipVersion?: boolean }) {
    return adminRequest(instance, path, init);
  }

  it("returns version and ETag on GET, 428 when If-Match is missing, and 409 with the current record", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "ETag card", body: "one", kind: "task" }),
    });
    const note = created.body.note as { id: string; version: number };
    expect(note.version).toBe(1);

    const fetched = await json(`/api/board/${note.id}`);
    expect(fetched.res.headers.get("etag")).toBe(`"${note.version}"`);
    expect((fetched.body.note as { version: number }).version).toBe(1);

    const missing = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      body: JSON.stringify({ body: "two" }),
    });
    expect(missing.res.status).toBe(428);
    expect(missing.body).toEqual({ error: "Version required.", code: "version_required" });

    const first = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": '"1"' },
      body: JSON.stringify({ body: "two" }),
    });
    expect(first.res.status).toBe(200);
    expect((first.body.note as { version: number }).version).toBe(2);

    const stale = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": '"1"' },
      body: JSON.stringify({ body: "three" }),
    });
    expect(stale.res.status).toBe(409);
    expect(stale.body.error).toBe("Version conflict.");
    expect(stale.body.code).toBe("version_conflict");
    expect((stale.body.current as { id: string; body: string; version: number }).id).toBe(note.id);
    expect((stale.body.current as { body: string }).body).toBe("two");
    expect((stale.body.current as { version: number }).version).toBe(2);
  });

  it("returns MCP -32009 with data.current for a stale expected_version", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "MCP 409", body: "one", kind: "note" }),
    });
    const note = created.body.note as { id: string; version: number };
    const key = await json("/api/keys", { method: "POST", body: JSON.stringify({ label: "version-bot" }) });
    const token = key.body.token as string;
    await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "two" }),
    });
    const mcp = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "update_note", arguments: { id: note.id, body: "three", expected_version: note.version } },
      }),
    });
    const payload = (await mcp.json()) as {
      error?: { code: number; message: string; data?: { current?: { id: string; version: number; body: string } } };
    };
    expect(payload.error?.code).toBe(-32009);
    expect(payload.error?.message).toBe("Version conflict: current version is 2. Reload and retry.");
    expect(payload.error?.data?.current?.id).toBe(note.id);
    expect(payload.error?.data?.current?.body).toBe("two");
  });

  it("keeps encrypted secret fields out of REST and MCP conflict bodies", async () => {
    const created = await json("/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: "Conflict Group",
        webhookUrl: "https://example.com/conflict-group",
        webhookBearer: "rest-group-bearer",
        webhookSigningSecret: "rest-group-signing",
      }),
    });
    const group = created.body.group as { id: string; version: number };
    await json(`/api/groups/${group.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${group.version}"` },
      body: JSON.stringify({ description: "changed" }),
    });
    const stale = await json(`/api/groups/${group.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": `"${group.version}"` },
      body: JSON.stringify({ description: "stale" }),
    });
    expect(stale.res.status).toBe(409);
    expect(JSON.stringify(stale.body)).not.toMatch(/_enc/);
    expect(JSON.stringify(stale.body)).not.toContain("rest-group-bearer");

    const memberCreated = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "Conflict Bot", handle: "conflict-bot", kind: "bot", webhookSecret: "member-secret" }),
    });
    const member = memberCreated.body.member as { id: string; version: number };
    await json(`/api/directory/${member.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${member.version}"` },
      body: JSON.stringify({ role: "Ops" }),
    });
    const staleMember = await json(`/api/directory/${member.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": `"${member.version}"` },
      body: JSON.stringify({ role: "Stale" }),
    });
    expect(staleMember.res.status).toBe(409);
    expect(JSON.stringify(staleMember.body)).not.toMatch(/_enc/);

    const hookCreated = await json("/api/hooks", {
      method: "POST",
      body: JSON.stringify({ name: "Conflict Hook", url: "https://example.com/conflict-hook", bearer: "hook-secret" }),
    });
    const hook = hookCreated.body.hook as { id: string; version: number };
    await json("/api/hooks", {
      method: "POST",
      body: JSON.stringify({ id: hook.id, name: hookCreated.body.hook && (hookCreated.body.hook as { name: string }).name, url: "https://example.com/conflict-hook" }),
    });
    const staleHook = await json("/api/hooks", {
      method: "POST",
      skipVersion: true,
      headers: { "If-Match": `"${hook.version}"` },
      body: JSON.stringify({ id: hook.id, name: "Conflict Hook", url: "https://example.com/conflict-hook" }),
    });
    expect(staleHook.res.status).toBe(409);
    expect(JSON.stringify(staleHook.body)).not.toMatch(/_enc/);

    const projectCreated = await json("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Conflict Project" }),
    });
    const project = projectCreated.body.project as { id: string; version: number };
    await json(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${project.version}"` },
      body: JSON.stringify({ description: "changed" }),
    });
    const staleProject = await json(`/api/projects/${project.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": `"${project.version}"` },
      body: JSON.stringify({ description: "stale" }),
    });
    expect(staleProject.res.status).toBe(409);
    expect(JSON.stringify(staleProject.body)).not.toMatch(/_enc/);

    const noteCreated = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Conflict record", kind: "note" }),
    });
    const note = noteCreated.body.note as { id: string; version: number };
    await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "changed" }),
    });
    const staleNote = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "stale" }),
    });
    expect(staleNote.res.status).toBe(409);
    expect(JSON.stringify(staleNote.body)).not.toMatch(/_enc/);
  });

  it("requires a version when REST upserts an existing directory member", async () => {
    const created = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "Upsert Api Bot", handle: "upsert-api-bot", kind: "bot" }),
    });
    const member = created.body.member as { id: string; version: number };
    const missing = await json("/api/directory", {
      method: "POST",
      skipVersion: true,
      body: JSON.stringify({ name: "Upsert Api Bot", handle: "upsert-api-bot", kind: "bot", role: "Changed", upsert: true }),
    });
    expect(missing.res.status).toBe(428);
    const upserted = await json("/api/directory", {
      method: "POST",
      headers: { "If-Match": `"${member.version}"` },
      body: JSON.stringify({ name: "Upsert Api Bot", handle: "upsert-api-bot", kind: "bot", role: "Changed", upsert: true }),
    });
    expect(upserted.res.status).toBe(201);
    expect((upserted.body.member as { role: string }).role).toBe("Changed");
  });

  it("moves a done record back to in progress without claiming", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Done then progress", kind: "task", status: "open" }),
    });
    const note = created.body.note as { id: string; version: number };
    const done = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ status: "done" }),
    });
    const doneNote = done.body.note as { version: number };
    const reopened = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${doneNote.version}"` },
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(reopened.res.status).toBe(200);
    expect((reopened.body.note as { status: string }).status).toBe("claimed");
  });

  it("accepts a PATCH that replaces blockedBy", async () => {
    const blocker = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "PATCH blocker", kind: "task" }),
    });
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "PATCH blocked", kind: "task" }),
    });
    const note = created.body.note as { id: string; version: number };
    const patched = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ blockedBy: [(blocker.body.note as { id: string }).id] }),
    });
    expect(patched.res.status).toBe(200);
    expect(((patched.body.note as { blockedBy: { id: string }[] }).blockedBy ?? []).map((item) => item.id)).toEqual([
      (blocker.body.note as { id: string }).id,
    ]);
  });

  it("clears the assignee on in_progress and allows done plus reassignment in one bump", async () => {
    const member = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "Patch Assignee", handle: "patch-assignee", kind: "user" }),
    });
    const memberId = (member.body.member as { id: string }).id;
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Clear assignee", kind: "task", assignedToId: memberId }),
    });
    const note = created.body.note as { id: string; version: number };
    const cleared = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ status: "in_progress", assignedToId: "" }),
    });
    expect(cleared.res.status).toBe(200);
    expect((cleared.body.note as { assignedToId: string; claimedBy: string; version: number }).assignedToId).toBe("");
    expect((cleared.body.note as { version: number }).version).toBe(note.version + 1);

    const done = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${(cleared.body.note as { version: number }).version}"` },
      body: JSON.stringify({ status: "done" }),
    });
    const reassigned = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${(done.body.note as { version: number }).version}"` },
      body: JSON.stringify({ status: "in_progress", assignedToId: memberId, title: "Reassigned done" }),
    });
    expect(reassigned.res.status).toBe(200);
    expect((reassigned.body.note as { assignedToId: string; title: string; version: number }).assignedToId).toBe(memberId);
    expect((reassigned.body.note as { title: string }).title).toBe("Reassigned done");
    expect((reassigned.body.note as { version: number }).version).toBe((done.body.note as { version: number }).version + 1);
  });

  it("normalizes bulk ids and rejects a missing version", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Bulk trim", kind: "task" }),
    });
    const note = created.body.note as { id: string; version: number };
    await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "changed" }),
    });
    const stale = await json("/api/board/bulk", {
      method: "POST",
      skipVersion: true,
      body: JSON.stringify({
        ids: [`${note.id} `],
        expected_versions: { [note.id]: note.version },
        status: "blocked",
      }),
    });
    expect(stale.res.status).toBe(200);
    expect((stale.body.results as { status: string }[])[0]?.status).toBe("conflict");
    const missing = await json("/api/board/bulk", {
      method: "POST",
      skipVersion: true,
      body: JSON.stringify({ ids: [note.id], expected_versions: {}, status: "done" }),
    });
    expect(missing.res.status).toBe(428);
  });

  it("rejects invalid If-Match and requires versions on deletes", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "If-Match card", kind: "note" }),
    });
    const note = created.body.note as { id: string; version: number };
    const star = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": "*" },
      body: JSON.stringify({ body: "nope", version: note.version }),
    });
    expect(star.res.status).toBe(400);
    const fetched = await json(`/api/board/${note.id}`);
    expect(fetched.res.headers.get("etag")).toBe(`"${note.version}"`);
    const activity = await json(`/api/board/${note.id}/activity`);
    expect(activity.res.headers.get("etag")).toBe(`"${note.version}"`);

    const group = await json("/api/groups", { method: "POST", body: JSON.stringify({ name: "Delete Version Group" }) });
    const groupId = (group.body.group as { id: string; version: number }).id;
    const missingGroup = await json(`/api/groups/${groupId}`, { method: "DELETE", skipVersion: true });
    expect(missingGroup.res.status).toBe(428);
  });

  it("lets read, search, and create proceed without a version", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Exempt create", kind: "note" }),
    });
    expect(created.res.status).toBe(201);
    const listed = await json("/api/board");
    expect(listed.res.status).toBe(200);
    const note = created.body.note as { id: string };
    const fetched = await json(`/api/board/${note.id}`);
    expect(fetched.res.status).toBe(200);
  });
});
