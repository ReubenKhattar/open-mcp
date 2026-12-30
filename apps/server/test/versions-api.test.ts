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

  it("accepts quoted and bare If-Match and rejects weak tags, stars, lists, and archive junk", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "If-Match forms", kind: "note" }),
    });
    const note = created.body.note as { id: string; version: number };
    const quoted = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "quoted" }),
    });
    expect(quoted.res.status).toBe(200);
    const afterQuoted = quoted.body.note as { version: number };
    const bare = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": String(afterQuoted.version) },
      body: JSON.stringify({ body: "bare" }),
    });
    expect(bare.res.status).toBe(200);

    for (const header of ['W/"3"', "*", '"3", "4"', "abc"]) {
      const rejected = await json(`/api/board/${note.id}`, {
        method: "PATCH",
        skipVersion: true,
        headers: { "If-Match": header },
        body: JSON.stringify({ body: "nope", version: 3 }),
      });
      expect(rejected.res.status).toBe(400);
      expect(rejected.body.code).toBe("invalid_if_match");
    }

    const project = await json("/api/projects", { method: "POST", body: JSON.stringify({ name: `Archive Match ${Date.now()}` }) });
    const projectId = (project.body.project as { id: string }).id;
    for (const header of ["*", "abc"]) {
      const archived = await json(`/api/projects/${projectId}/archive`, {
        method: "POST",
        skipVersion: true,
        headers: { "If-Match": header },
        body: JSON.stringify({}),
      });
      expect(archived.res.status).toBe(400);
      expect(archived.body.code).toBe("invalid_if_match");
    }
  });

  it("rejects non-integer and over-cap bulk versions", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Bulk types", kind: "task" }),
    });
    const note = created.body.note as { id: string };
    const truthy = await json("/api/board/bulk", {
      method: "POST",
      skipVersion: true,
      body: JSON.stringify({ ids: [note.id], expected_versions: { [note.id]: true }, status: "done" }),
    });
    expect(truthy.res.status).toBe(400);
    const over = await json("/api/board/bulk", {
      method: "POST",
      skipVersion: true,
      body: JSON.stringify({ ids: [note.id], expected_versions: { [note.id]: 2147483648 }, status: "done" }),
    });
    expect(over.res.status).toBe(400);
  });

  it("clears claimedBy when assigned_to_id is empty and bumps the other end of a replaced link", async () => {
    const member = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "REST Clear", handle: `rest-clear-${Date.now()}`, kind: "user" }),
    });
    const memberId = (member.body.member as { id: string }).id;
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "REST claimed", kind: "task", assignedToId: memberId, status: "claimed" }),
    });
    const note = created.body.note as { id: string; version: number; claimedBy: string };
    expect(note.claimedBy).toBeTruthy();
    const cleared = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ assigned_to_id: "" }),
    });
    expect(cleared.res.status).toBe(200);
    expect((cleared.body.note as { assignedToId: string; claimedBy: string }).assignedToId).toBe("");
    expect((cleared.body.note as { claimedBy: string }).claimedBy).toBe("");

    const blocker = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "REST blocker", kind: "task" }),
    });
    const blocked = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "REST blocked", kind: "task" }),
    });
    const blockerNote = blocker.body.note as { id: string; version: number };
    const blockedNote = blocked.body.note as { id: string; version: number };
    const linked = await json(`/api/board/${blockedNote.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${blockedNote.version}"` },
      body: JSON.stringify({ blockedBy: [blockerNote.id] }),
    });
    expect(linked.res.status).toBe(200);
    const blockerAfter = await json(`/api/board/${blockerNote.id}`);
    expect((blockerAfter.body.note as { version: number }).version).toBe(blockerNote.version + 1);
  });

  it("returns 409 when a record is already at the version cap", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "REST max version", kind: "note" }),
    });
    const note = created.body.note as { id: string };
    await instance.db.query("update board_notes set version = $2 where id = $1", [note.id, 2147483647]);
    const overflow = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": '"2147483647"' },
      body: JSON.stringify({ body: "nope" }),
    });
    expect(overflow.res.status).toBe(409);
    expect(overflow.body.code).toBe("version_conflict");
    expect(String(overflow.body.error)).not.toMatch(/integer out of range/i);
  });

  it("lets only one concurrent REST roster add or member delete win", async () => {
    for (let i = 0; i < 5; i++) {
      const group = await json("/api/groups", { method: "POST", body: JSON.stringify({ name: `REST roster ${i} ${Date.now()}` }) });
      const groupRow = group.body.group as { id: string; version: number };
      const first = await json("/api/directory", {
        method: "POST",
        body: JSON.stringify({ name: `REST A ${i}`, handle: `rest-a-${i}-${Date.now()}`, kind: "bot" }),
      });
      const second = await json("/api/directory", {
        method: "POST",
        body: JSON.stringify({ name: `REST B ${i}`, handle: `rest-b-${i}-${Date.now()}`, kind: "bot" }),
      });
      const firstId = (first.body.member as { id: string }).id;
      const secondId = (second.body.member as { id: string }).id;
      const adds = await Promise.all([
        json(`/api/groups/${groupRow.id}/members`, {
          method: "POST",
          skipVersion: true,
          headers: { "If-Match": `"${groupRow.version}"` },
          body: JSON.stringify({ member: firstId }),
        }),
        json(`/api/groups/${groupRow.id}/members`, {
          method: "POST",
          skipVersion: true,
          headers: { "If-Match": `"${groupRow.version}"` },
          body: JSON.stringify({ member: secondId }),
        }),
      ]);
      expect(adds.filter((item) => item.res.status === 201)).toHaveLength(1);
      expect(adds.filter((item) => item.res.status === 409)).toHaveLength(1);
      const roster = await json(`/api/groups/${groupRow.id}/members`);
      expect((roster.body.members as unknown[]).length).toBe(1);
      const afterAdd = await json("/api/groups");
      const currentGroup = (afterAdd.body.groups as { id: string; version: number }[]).find((item) => item.id === groupRow.id)!;
      expect(currentGroup.version).toBe(groupRow.version + 1);

      const member = first.body.member as { id: string; version: number };
      const raced = await Promise.all([
        json(`/api/directory/${member.id}`, {
          method: "PATCH",
          skipVersion: true,
          headers: { "If-Match": `"${member.version}"` },
          body: JSON.stringify({ role: "Race" }),
        }),
        json(`/api/directory/${member.id}`, {
          method: "DELETE",
          skipVersion: true,
          headers: { "If-Match": `"${member.version}"` },
        }),
      ]);
      expect(raced.filter((item) => item.res.status === 200)).toHaveLength(1);
      expect(raced.filter((item) => item.res.status === 409 || item.res.status === 404)).toHaveLength(1);
    }
  });

  it("returns the post-change record version from link and unlink", async () => {
    const from = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Link version from", kind: "task" }),
    });
    const to = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Link version to", kind: "task" }),
    });
    const fromNote = from.body.note as { id: string; version: number };
    const toNote = to.body.note as { id: string; version: number };
    const linked = await json(`/api/board/${fromNote.id}/links`, {
      method: "POST",
      headers: { "If-Match": `"${fromNote.version}"` },
      body: JSON.stringify({ toId: toNote.id, kind: "related_to" }),
    });
    expect(linked.res.status).toBe(201);
    expect(linked.body.version).toBe(fromNote.version + 1);
    const unlinked = await json(`/api/board/${fromNote.id}/unlink`, {
      method: "POST",
      headers: { "If-Match": `"${fromNote.version + 1}"` },
      body: JSON.stringify({ toId: toNote.id, kind: "related_to" }),
    });
    expect(unlinked.res.status).toBe(200);
    expect(unlinked.body.version).toBe(fromNote.version + 2);
  });

  it("does not bump a group version for a no-op roster add or remove", async () => {
    const group = await json("/api/groups", { method: "POST", body: JSON.stringify({ name: `No-op roster ${Date.now()}` }) });
    const groupRow = group.body.group as { id: string; version: number };
    const member = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: "No-op Member", handle: `noop-${Date.now()}`, kind: "bot" }),
    });
    const memberId = (member.body.member as { id: string }).id;
    const added = await json(`/api/groups/${groupRow.id}/members`, {
      method: "POST",
      headers: { "If-Match": `"${groupRow.version}"` },
      body: JSON.stringify({ member: memberId }),
    });
    expect(added.res.status).toBe(201);
    const afterAdd = added.body.version as number;
    const again = await json(`/api/groups/${groupRow.id}/members`, {
      method: "POST",
      skipVersion: true,
      headers: { "If-Match": `"${afterAdd}"` },
      body: JSON.stringify({ member: memberId }),
    });
    expect(again.res.status).toBe(200);
    expect(again.body.version).toBe(afterAdd);
    const staleAdd = await json(`/api/groups/${groupRow.id}/members`, {
      method: "POST",
      skipVersion: true,
      headers: { "If-Match": `"${groupRow.version}"` },
      body: JSON.stringify({ member: memberId }),
    });
    expect(staleAdd.res.status).toBe(409);
    const removed = await json(`/api/groups/${groupRow.id}/members/${memberId}`, {
      method: "DELETE",
      headers: { "If-Match": `"${afterAdd}"` },
    });
    expect(removed.res.status).toBe(200);
    const afterRemove = removed.body.version as number;
    const missing = await json(`/api/groups/${groupRow.id}/members/${memberId}`, {
      method: "DELETE",
      skipVersion: true,
      headers: { "If-Match": `"${afterRemove}"` },
    });
    expect(missing.res.status).toBe(200);
    expect(missing.body.version).toBe(afterRemove);
    const staleRemove = await json(`/api/groups/${groupRow.id}/members/${memberId}`, {
      method: "DELETE",
      skipVersion: true,
      headers: { "If-Match": `"${afterAdd}"` },
    });
    expect(staleRemove.res.status).toBe(409);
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
