import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_MIGRATIONS, createDbClient, McpToolRegistry, runMigrations, type DbClient } from "@open-mcp/core";
import { createNotesToolModule, NOTES_MIGRATIONS, NotesStore, VersionConflictError } from "../src/index.js";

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

  it("returns MCP -32009 when expected_version is stale or omitted", async () => {
    const note = await store.createNote({ title: "MCP conflict", body: "x", kind: "note" });
    const stale = await registry.callTool("update_note", { id: note.id, body: "y", expected_version: 99 }, ctx);
    expect(stale.rpcError?.code).toBe(-32009);
    expect(stale.rpcError?.message).toBe(`Version conflict: current version is ${note.version}. Reload and retry.`);
    const omitted = await registry.callTool("update_note", { id: note.id, body: "z" }, ctx);
    expect(omitted.rpcError?.code).toBe(-32009);
    const read = await registry.callTool("get_note", { id: note.id }, ctx);
    expect(read.isError).toBeFalsy();
    expect(read.text).toContain(`version: ${note.version}`);
  });

  it("allows claim by title to omit expected_version", async () => {
    const task = await store.createNote({ title: "Claim by title task", kind: "task", status: "open" });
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
    await store.addGroupMember(group.id, member.id);
    const afterAdd = (await store.listGroups()).find((item) => item.id === group.id);
    expect(afterAdd?.version).toBe(group.version + 1);
    await store.removeGroupMember(group.id, member.id);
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
});
