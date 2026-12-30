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
});
