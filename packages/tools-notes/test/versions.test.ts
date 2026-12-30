import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, McpToolRegistry, runMigrations, type DbClient } from "@open-mcp/core";
import { createNotesToolModule, MAX_VERSION, NOTES_MIGRATIONS, NotesStore, parseIfMatch, VersionConflictError } from "../src/index.js";

describe("record versions, atomic claim, and import conflicts", () => {
  let db: DbClient;
  let store: NotesStore;
  let registry: McpToolRegistry;
  const ctx = { identity: { kind: "api_key" as const, id: "k", label: "tester" } };

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
    });
    registry = new McpToolRegistry();
    registry.register(createNotesToolModule(store));
  });

  afterAll(async () => {
    await db.close();
  });

  it("starts records at version 1 and bumps on comment, append, and field updates", async () => {
    const note = await store.createNote({ title: "Version start", body: "one", kind: "task", status: "open" });
    expect(note.version).toBe(1);
    const commented = await store.appendToNote(note.id, "a comment", { expectedVersion: 1 });
    expect(commented.version).toBe(2);
    const updated = await store.updateNote(note.id, { title: "Version next", expectedVersion: 2 });
    expect(updated.version).toBe(3);
  });

  it("rejects a stale expectedVersion with the current record", async () => {
    const note = await store.createNote({ title: "Race", body: "body", kind: "task", status: "open" });
    await store.updateNote(note.id, { body: "first", expectedVersion: 1 });
    await expect(store.updateNote(note.id, { body: "second", expectedVersion: 1 })).rejects.toBeInstanceOf(VersionConflictError);
    const current = await store.getNoteById(note.id);
    expect(current?.body).toBe("first");
    expect(current?.version).toBe(2);
  });

  it("lets only one concurrent claim win", async () => {
    const note = await store.createNote({ title: "Claim race", kind: "task", status: "open" });
    const results = await Promise.allSettled([
      store.claimNote(note.id, { actor: "alice", expectedVersion: 1 }),
      store.claimNote(note.id, { actor: "bob", expectedVersion: 1 }),
    ]);
    const wins = results.filter((item) => item.status === "fulfilled");
    const losses = results.filter((item) => item.status === "rejected");
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    const current = await store.getNoteById(note.id);
    expect(current?.status).toBe("claimed");
    expect(["alice", "bob"]).toContain(current?.claimedBy);
  });

  it("lets the same actor claim twice without changing the assignee", async () => {
    const note = await store.createNote({ title: "Claim twice", kind: "task", status: "open" });
    const first = await store.claimNote(note.id, { actor: "alice", expectedVersion: 1 });
    const second = await store.claimNote(note.id, { actor: "alice", expectedVersion: first.version });
    expect(second.claimedBy).toBe("alice");
    expect(second.version).toBe(first.version);
  });

  it("bumps affected records when a project is renamed and does not require per-record versions", async () => {
    const project = await store.createProject({ name: "Rename Me" });
    const note = await store.createNote({ title: "In project", project: "Rename Me", kind: "note" });
    expect(note.version).toBe(1);
    await store.updateProject(project.id, { name: "Renamed", expectedVersion: project.version });
    const moved = await store.getNoteById(note.id);
    expect(moved?.project).toBe("Renamed");
    expect(moved?.version).toBe(2);
  });

  it("reports bulk conflicts per id and still commits the other ids", async () => {
    const a = await store.createNote({ title: "Bulk A", kind: "task", status: "open" });
    const b = await store.createNote({ title: "Bulk B", kind: "task", status: "open" });
    await store.updateNote(a.id, { body: "changed", expectedVersion: 1 });
    const result = await store.bulkUpdateDetailed([a.id, b.id], {
      status: "blocked",
      expectedVersions: { [a.id]: 1, [b.id]: 1 },
    });
    expect(result.results.find((item) => item.id === a.id)?.status).toBe("conflict");
    expect(result.results.find((item) => item.id === b.id)?.status).toBe("updated");
    expect((await store.getNoteById(a.id))?.status).toBe("open");
    expect((await store.getNoteById(b.id))?.status).toBe("blocked");
  });

  it("treats same-version import with different content as a conflict and keeps the existing row", async () => {
    const note = await store.createNote({ title: "Import me", body: "local", kind: "note" });
    const result = await store.importBoard([
      {
        id: note.id,
        title: "Import me",
        body: "incoming",
        version: note.version,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      },
    ]);
    expect(result.conflicts).toHaveLength(1);
    expect((await store.getNoteById(note.id))?.body).toBe("local");
  });

  it("returns MCP -32009 when expected_version is stale and -32602 when it is omitted", async () => {
    const note = await store.createNote({ title: "MCP conflict", body: "x", kind: "note" });
    const stale = await registry.callTool("update_note", { id: note.id, body: "y", expected_version: 99 }, ctx);
    expect(stale.rpcError?.code).toBe(-32009);
    expect(stale.rpcError?.message).toBe(`Version conflict: current version is ${note.version}. Reload and retry.`);
    const omitted = await registry.callTool("update_note", { id: note.id, body: "z" }, ctx);
    expect(omitted.rpcError?.code).toBe(-32602);
    expect(omitted.rpcError?.message).toBe("Version required.");
    const read = await registry.callTool("get_note", { id: note.id }, ctx);
    expect(read.isError).toBeFalsy();
    expect(read.text).toContain(`version: ${note.version}`);
  });

  it("allows claim by title to omit expected_version", async () => {
    const task = await store.createNote({ title: "Claim by title task", kind: "task", status: "open" });
    await store.createMember({ name: "Carol", handle: "carol", kind: "user" });
    const claimed = await registry.callTool("claim", { name: "Claim by title task", actor: "carol" }, ctx);
    expect(claimed.isError).toBeFalsy();
    expect((await store.getNoteById(task.id))?.claimedBy).toBe("carol");
  });

  it("keeps encrypted secret fields out of MCP conflict bodies", async () => {
    const group = await store.createGroup({
      name: "Secret Group",
      webhookUrl: "https://example.com/group",
      webhookBearer: "group-bearer-secret",
      webhookSigningSecret: "group-signing-secret",
    });
    await store.updateGroup(group.id, { description: "changed", expectedVersion: group.version });
    const stale = await registry.callTool("update_group", { id: group.id, description: "stale", expected_version: group.version }, ctx);
    expect(stale.rpcError?.code).toBe(-32009);
    expect(JSON.stringify(stale.rpcError)).not.toMatch(/_enc/);
    expect(JSON.stringify(stale.rpcError?.data)).not.toContain("group-bearer-secret");

    const member = await store.createMember({
      name: "Secret Bot",
      handle: "secret-bot",
      kind: "bot",
      webhookSecret: "member-secret",
    });
    await store.updateMember(member.id, { role: "Ops", expectedVersion: member.version });
    const staleMember = await registry.callTool(
      "update_directory_member",
      { id: member.id, role: "Stale", expected_version: member.version },
      ctx,
    );
    expect(JSON.stringify(staleMember.rpcError)).not.toMatch(/_enc/);

    const hook = await store.saveHook({
      name: "Secret Hook",
      url: "https://example.com/hook",
      bearer: "hook-secret",
      signingSecret: "hook-signing",
    });
    await store.saveHook({
      id: hook.id,
      name: hook.name,
      url: hook.url,
      expectedVersion: hook.version,
    });
    const staleHook = await registry.callTool(
      "create_global_webhook",
      { id: hook.id, name: hook.name, url: hook.url, expected_version: hook.version },
      ctx,
    );
    expect(JSON.stringify(staleHook.rpcError)).not.toMatch(/_enc/);
  });

  it("lets only one concurrent link with the same version succeed", async () => {
    const from = await store.createNote({ title: "Link source", kind: "task", status: "open" });
    const a = await store.createNote({ title: "Link A", kind: "task", status: "open" });
    const b = await store.createNote({ title: "Link B", kind: "task", status: "open" });
    const results = await Promise.allSettled([
      store.linkRecords(from.id, a.id, "blocked_by", { expectedVersion: 1 }),
      store.linkRecords(from.id, b.id, "blocked_by", { expectedVersion: 1 }),
    ]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((item) => item.status === "rejected")).toHaveLength(1);
    const links = await store.listRecordLinks(from.id);
    expect(links.links).toHaveLength(1);
    expect((await store.getNoteById(from.id))?.version).toBe(2);
  });

  it("bumps both records on unlink, group roster changes, and project revive", async () => {
    const from = await store.createNote({ title: "Unlink from", kind: "note" });
    const to = await store.createNote({ title: "Unlink to", kind: "note" });
    await store.linkRecords(from.id, to.id, "related_to", { expectedVersion: 1 });
    const fromLinked = await store.getNoteById(from.id);
    const toLinked = await store.getNoteById(to.id);
    await store.unlinkRecords(from.id, to.id, "related_to", { expectedVersion: fromLinked!.version });
    expect((await store.getNoteById(from.id))?.version).toBe(fromLinked!.version + 1);
    expect((await store.getNoteById(to.id))?.version).toBe(toLinked!.version + 1);

    const group = await store.createGroup({ name: "Roster Group" });
    const member = await store.createMember({ name: "Roster Bot", handle: "roster-bot", kind: "bot" });
    await store.addGroupMember(group.id, member.id, group.version);
    const afterAdd = (await store.listGroups()).find((item) => item.id === group.id);
    expect(afterAdd?.version).toBe(group.version + 1);
    await store.removeGroupMember(group.id, member.id, afterAdd!.version);
    const afterRemove = (await store.listGroups()).find((item) => item.id === group.id);
    expect(afterRemove?.version).toBe(afterAdd!.version + 1);

    const project = await store.createProject({ name: "Revive Me" });
    await store.archiveProject(project.id, project.version);
    const revived = await store.createProject({ name: "Revive Me" });
    expect(revived.archivedAt).toBeNull();
    expect(revived.version).toBe(project.version + 2);
  });

  it("requires a version when upserting an existing directory member", async () => {
    const member = await store.createMember({ name: "Upsert Bot", handle: "upsert-bot", kind: "bot" });
    await expect(
      store.createMember({ name: "Upsert Bot", handle: "upsert-bot", kind: "bot", role: "Changed", upsert: true }),
    ).rejects.toMatchObject({ code: "version_required" });
    const updated = await store.createMember({
      name: "Upsert Bot",
      handle: "upsert-bot",
      kind: "bot",
      role: "Changed",
      upsert: true,
      expectedVersion: member.version,
    });
    expect(updated.role).toBe("Changed");
    const internal = await store.createMember({
      name: "Upsert Bot",
      handle: "upsert-bot",
      kind: "bot",
      role: "Setup",
      upsert: true,
      internal: true,
    });
    expect(internal.role).toBe("Setup");
  });

  it("includes version in list tool output", async () => {
    await store.createGroup({ name: "Listed Group" });
    await store.createProject({ name: "Listed Project" });
    await store.createMember({ name: "Listed Bot", handle: "listed-bot", kind: "bot" });
    await store.saveHook({ name: "Listed Hook", url: "https://example.com/listed" });
    const groups = await registry.callTool("list_groups", {}, ctx);
    const projects = await registry.callTool("list_projects", {}, ctx);
    const directory = await registry.callTool("list_directory", {}, ctx);
    const hooks = await registry.callTool("list_global_webhooks", {}, ctx);
    expect(groups.text).toMatch(/version: \d+/);
    expect(projects.text).toMatch(/version: \d+/);
    expect(directory.text).toMatch(/version: \d+/);
    expect(hooks.text).toMatch(/version: \d+/);
  });

  it("replaces blocked_by through update_note without a stale version conflict", async () => {
    const note = await store.createNote({ title: "Needs blocker", kind: "task", status: "open" });
    const blocker = await store.createNote({ title: "The blocker", kind: "task", status: "open" });
    const updated = await registry.callTool(
      "update_note",
      { id: note.id, title: "Needs blocker updated", blocked_by: [blocker.id], expected_version: note.version },
      ctx,
    );
    expect(updated.isError).toBeFalsy();
    const current = await store.getNoteById(note.id);
    expect(current?.title).toBe("Needs blocker updated");
    expect(current?.blockedBy.map((item) => item.id)).toEqual([blocker.id]);
    expect((await store.getNoteById(blocker.id))?.version).toBe(blocker.version + 1);
  });

  it("rolls back a stale MCP update that also replaces links", async () => {
    const note = await store.createNote({ title: "Atomic links", body: "keep", kind: "task", status: "open" });
    const blocker = await store.createNote({ title: "Atomic blocker", kind: "task", status: "open" });
    await store.updateNote(note.id, { body: "changed", expectedVersion: note.version });
    const stale = await registry.callTool(
      "update_note",
      { id: note.id, body: "lost", blocked_by: [blocker.id], expected_version: note.version },
      ctx,
    );
    expect(stale.rpcError?.code).toBe(-32009);
    const current = await store.getNoteById(note.id);
    expect(current?.body).toBe("changed");
    expect(current?.blockedBy).toEqual([]);
  });

  it("claims an open task already assigned to the actor", async () => {
    const member = await store.createMember({ name: "Claim Self", handle: "claim-self", kind: "bot" });
    const note = await store.createNote({
      title: "Assigned open",
      kind: "task",
      status: "open",
      assignedToId: member.id,
    });
    const claimed = await store.claimNote(note.id, { actorId: member.id, expectedVersion: note.version });
    expect(claimed.status).toBe("claimed");
    expect(claimed.version).toBe(note.version + 1);
  });

  it("bumps both records when adding blocked_by and conflicts on a stale repeat link", async () => {
    const from = await store.createNote({ title: "Blocked from", kind: "task", status: "open" });
    const to = await store.createNote({ title: "Blocked to", kind: "task", status: "open" });
    await store.linkRecords(from.id, to.id, "blocked_by", { expectedVersion: from.version });
    expect((await store.getNoteById(from.id))?.version).toBe(2);
    expect((await store.getNoteById(to.id))?.version).toBe(2);
    await expect(store.linkRecords(from.id, to.id, "blocked_by", { expectedVersion: 1 })).rejects.toMatchObject({
      code: "version_conflict",
    });
  });

  it("bumps groups when a roster member is deleted", async () => {
    const group = await store.createGroup({ name: "Delete Roster" });
    const member = await store.createMember({ name: "Delete Me", handle: "delete-me-roster", kind: "bot" });
    await store.addGroupMember(group.id, member.id, group.version);
    const before = (await store.listGroups()).find((item) => item.id === group.id)!;
    await store.deleteMember(member.id, { expectedVersion: member.version, revokeKeys: false });
    const after = (await store.listGroups()).find((item) => item.id === group.id)!;
    expect(after.version).toBe(before.version + 1);
  });

  it("requires versions for group roster changes and deletes", async () => {
    const group = await store.createGroup({ name: "Versioned Roster" });
    const member = await store.createMember({ name: "Roster Version", handle: "roster-version", kind: "bot" });
    await expect(store.addGroupMember(group.id, member.id)).rejects.toMatchObject({ code: "version_required" });
    await store.addGroupMember(group.id, member.id, group.version);
    const afterAdd = (await store.listGroups()).find((item) => item.id === group.id)!;
    await expect(store.removeGroupMember(group.id, member.id)).rejects.toMatchObject({ code: "version_required" });
    await store.removeGroupMember(group.id, member.id, afterAdd.version);
    const afterRemove = (await store.listGroups()).find((item) => item.id === group.id)!;
    await expect(store.deleteGroup(group.id)).rejects.toMatchObject({ code: "version_required" });
    await store.deleteGroup(group.id, afterRemove.version);
    const hook = await store.saveHook({ name: "Delete Hook", url: "https://example.com/delete-hook" });
    await expect(store.deleteHook(hook.id)).rejects.toMatchObject({ code: "version_required" });
    expect(await store.deleteHook(hook.id, hook.version)).toBe(true);
  });

  it("adds version columns to labels and spaces when those tables exist", async () => {
    const isolated = await createDbClient({ pgliteDataDir: "memory://" });
    try {
      await runMigrations(isolated, CORE_MIGRATIONS);
      await runMigrations(
        isolated,
        NOTES_MIGRATIONS.filter((migration) => migration.id !== "notes_0012_versions_and_dates"),
      );
      await isolated.exec("create table if not exists labels (id text primary key)");
      await isolated.exec("create table if not exists spaces (id text primary key)");
      await runMigrations(
        isolated,
        NOTES_MIGRATIONS.filter((migration) => migration.id === "notes_0012_versions_and_dates"),
      );
      const labels = await isolated.query<{ column_name: string }>(
        "select column_name from information_schema.columns where table_name = 'labels' and column_name = 'version'",
      );
      const spaces = await isolated.query<{ column_name: string }>(
        "select column_name from information_schema.columns where table_name = 'spaces' and column_name = 'version'",
      );
      expect(labels.rows).toHaveLength(1);
      expect(spaces.rows).toHaveLength(1);
    } finally {
      await isolated.close();
    }
  });

  it("accepts quoted and bare If-Match values and rejects weak tags, stars, and lists", () => {
    expect(parseIfMatch('"5"')).toBe(5);
    expect(parseIfMatch("5")).toBe(5);
    expect(() => parseIfMatch('W/"5"')).toThrow(/If-Match/);
    expect(() => parseIfMatch("*")).toThrow(/If-Match/);
    expect(() => parseIfMatch('"5", "6"')).toThrow(/If-Match/);
    expect(() => parseIfMatch("abc")).toThrow(/If-Match/);
    expect(() => parseIfMatch(" 5")).toThrow(/If-Match/);
    expect(() => parseIfMatch('"5" ')).toThrow(/If-Match/);
    expect(() => parseIfMatch(' "5"')).toThrow(/If-Match/);
  });

  it("does not bump a group version for a no-op roster add or remove", async () => {
    const group = await store.createGroup({ name: "No-op Roster" });
    const member = await store.createMember({ name: "No-op Bot", handle: "noop-bot", kind: "bot" });
    await store.addGroupMember(group.id, member.id, group.version);
    const afterAdd = (await store.listGroups()).find((item) => item.id === group.id)!;
    await store.addGroupMember(group.id, member.id, afterAdd.version);
    const afterNoopAdd = (await store.listGroups()).find((item) => item.id === group.id)!;
    expect(afterNoopAdd.version).toBe(afterAdd.version);
    await expect(store.addGroupMember(group.id, member.id, afterAdd.version - 1)).rejects.toMatchObject({ code: "version_conflict" });
    await store.removeGroupMember(group.id, member.id, afterNoopAdd.version);
    const afterRemove = (await store.listGroups()).find((item) => item.id === group.id)!;
    await store.removeGroupMember(group.id, member.id, afterRemove.version);
    const afterNoopRemove = (await store.listGroups()).find((item) => item.id === group.id)!;
    expect(afterNoopRemove.version).toBe(afterRemove.version);
    await expect(store.removeGroupMember(group.id, member.id, afterRemove.version - 1)).rejects.toMatchObject({ code: "version_conflict" });
  });

  it("clears claimedBy when assigned_to_id is emptied", async () => {
    const member = await store.createMember({ name: "Clear Claim", handle: "clear-claim", kind: "user" });
    const note = await store.createNote({
      title: "Claimed assignment",
      kind: "task",
      status: "claimed",
      assignedToId: member.id,
    });
    expect(note.claimedBy).toBeTruthy();
    const cleared = await store.updateNote(note.id, { assignedToId: "", expectedVersion: note.version });
    expect(cleared.assignedToId).toBe("");
    expect(cleared.claimedBy).toBe("");
    const mcpNote = await store.createNote({
      title: "MCP claimed assignment",
      kind: "task",
      status: "claimed",
      assignedToId: member.id,
    });
    const mcpCleared = await registry.callTool(
      "update_note",
      { id: mcpNote.id, assigned_to_id: "", expected_version: mcpNote.version },
      ctx,
    );
    expect(mcpCleared.isError).toBeFalsy();
    const after = await store.getNoteById(mcpNote.id);
    expect(after?.assignedToId).toBe("");
    expect(after?.claimedBy).toBe("");
  });

  it("returns a version conflict when a record is already at the version cap", async () => {
    const note = await store.createNote({ title: "Max version", kind: "note" });
    await db.query("update board_notes set version = $2 where id = $1", [note.id, MAX_VERSION]);
    await expect(store.updateNote(note.id, { body: "overflow", expectedVersion: MAX_VERSION })).rejects.toMatchObject({
      code: "version_conflict",
    });
    expect((await store.getNoteById(note.id))?.body).toBe(note.body);
    expect((await store.getNoteById(note.id))?.version).toBe(MAX_VERSION);
  });

  it("lets only one concurrent roster add or remove win", async () => {
    for (let i = 0; i < 5; i++) {
      const group = await store.createGroup({ name: `Race roster ${i} ${Date.now()}` });
      const first = await store.createMember({ name: `Race A ${i}`, handle: `race-a-${i}-${Date.now()}`, kind: "bot" });
      const second = await store.createMember({ name: `Race B ${i}`, handle: `race-b-${i}-${Date.now()}`, kind: "bot" });
      const added = await Promise.allSettled([
        store.addGroupMember(group.id, first.id, group.version),
        store.addGroupMember(group.id, second.id, group.version),
      ]);
      expect(added.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      expect(added.filter((item) => item.status === "rejected")).toHaveLength(1);
      const roster = await store.listGroupMembers(group.id);
      expect(roster).toHaveLength(1);
      const afterAdd = (await store.listGroups()).find((item) => item.id === group.id)!;
      expect(afterAdd.version).toBe(group.version + 1);

      const removed = await Promise.allSettled([
        store.removeGroupMember(group.id, roster[0]!.id, afterAdd.version),
        store.removeGroupMember(group.id, roster[0]!.id, afterAdd.version),
      ]);
      expect(removed.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      expect(removed.filter((item) => item.status === "rejected")).toHaveLength(1);
      expect(await store.listGroupMembers(group.id)).toHaveLength(0);
      expect((await store.listGroups()).find((item) => item.id === group.id)?.version).toBe(afterAdd.version + 1);
    }
  });

  it("lets only one concurrent MCP roster add win", async () => {
    for (let i = 0; i < 5; i++) {
      const group = await store.createGroup({ name: `MCP roster ${i} ${Date.now()}` });
      const first = await store.createMember({ name: `MCP A ${i}`, handle: `mcp-a-${i}-${Date.now()}`, kind: "bot" });
      const second = await store.createMember({ name: `MCP B ${i}`, handle: `mcp-b-${i}-${Date.now()}`, kind: "bot" });
      const results = await Promise.all([
        registry.callTool("add_group_member", { id: group.id, member: first.id, expected_version: group.version }, ctx),
        registry.callTool("add_group_member", { id: group.id, member: second.id, expected_version: group.version }, ctx),
      ]);
      expect(results.filter((item) => !item.isError)).toHaveLength(1);
      expect(results.filter((item) => item.rpcError?.code === -32009)).toHaveLength(1);
      expect(await store.listGroupMembers(group.id)).toHaveLength(1);
      expect((await store.listGroups()).find((item) => item.id === group.id)?.version).toBe(group.version + 1);
    }
  });

  it("lets only one concurrent member patch or delete win", async () => {
    for (let i = 0; i < 5; i++) {
      const member = await store.createMember({
        name: `Race member ${i}`,
        handle: `race-member-${i}-${Date.now()}`,
        kind: "bot",
      });
      const results = await Promise.allSettled([
        store.updateMember(member.id, { role: "Winner", expectedVersion: member.version }),
        store.deleteMember(member.id, { expectedVersion: member.version, revokeKeys: false }),
      ]);
      const wins = results.filter((item) => item.status === "fulfilled" && item.value);
      expect(wins).toHaveLength(1);
      const current = await store.findMember(member.id);
      if (results[1]?.status === "fulfilled" && results[1].value) {
        expect(current).toBeNull();
      } else {
        expect(current?.role).toBe("Winner");
        expect(current?.version).toBe(member.version + 1);
      }
    }
  });

  it("lets only one concurrent member delete win", async () => {
    for (let i = 0; i < 5; i++) {
      const member = await store.createMember({
        name: `Delete race ${i}`,
        handle: `delete-race-${i}-${Date.now()}`,
        kind: "bot",
      });
      const results = await Promise.allSettled([
        store.deleteMember(member.id, { expectedVersion: member.version, revokeKeys: false }),
        store.deleteMember(member.id, { expectedVersion: member.version, revokeKeys: false }),
      ]);
      const wins = results.filter((item) => item.status === "fulfilled" && item.value);
      expect(wins).toHaveLength(1);
      expect(await store.findMember(member.id)).toBeNull();
    }
  });

  it("lets only one concurrent group delete win", async () => {
    for (let i = 0; i < 5; i++) {
      const group = await store.createGroup({ name: `Delete group ${i} ${Date.now()}` });
      const results = await Promise.allSettled([
        store.deleteGroup(group.id, group.version),
        store.deleteGroup(group.id, group.version),
      ]);
      const wins = results.filter((item) => item.status === "fulfilled" && item.value);
      expect(wins).toHaveLength(1);
      expect(await store.getGroup(group.id)).toBeNull();
    }
  });
});
