import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CORE_MIGRATIONS,
  createDbClient,
  McpToolRegistry,
  runMigrations,
  type DbClient,
  type McpCallContext,
} from "@open-mcp/core";
import { createNotesToolModule, NOTES_MIGRATIONS, NotesStore } from "../src/index.js";

const ctxBotA: McpCallContext = {
  identity: { kind: "api_key", id: "key-a", label: "Agent Alpha" },
};
const ctxBotB: McpCallContext = {
  identity: { kind: "api_key", id: "key-b", label: "Backend Team" },
};

describe("@open-mcp/tools-notes", () => {
  let db: DbClient;
  let store: NotesStore;
  let registry: McpToolRegistry;

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: "memory://" });
    await runMigrations(db, [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS]);
    store = new NotesStore(db, {
      defaultProject: "Inbox",
      hookSecret: "unit-test-secret-encryption-key-2026",
      environment: "production",
    });
    registry = new McpToolRegistry();
    registry.register(createNotesToolModule(store));
  });

  afterAll(async () => {
    await db.close();
  });

  it("registers all 67 expected MCP tools", () => {
    const names = registry.listDescriptors().map((t) => t.name).sort();
    expect(names).toHaveLength(67);
    const expected = [
      "add_comment",
      "add_group_member",
      "add_to_named_note",
      "add_watcher",
      "append_to_note",
      "archive_project",
      "briefing",
      "capture",
      "claim",
      "complete",
      "create_directory_member",
      "create_global_webhook",
      "create_group",
      "create_label",
      "create_note",
      "create_project",
      "delete_api_key",
      "delete_directory_member",
      "delete_global_webhook",
      "delete_group",
      "delete_label",
      "delete_note",
      "export_board",
      "get_note",
      "get_settings",
      "import_board",
      "leave_handoff",
      "link_records",
      "list_activity",
      "list_changes",
      "list_directory",
      "list_global_webhooks",
      "list_group_members",
      "list_groups",
      "list_notes",
      "list_projects",
      "list_record_links",
      "list_subtasks",
      "list_webhook_deliveries",
      "open_daily_note",
      "open_tasks",
      "pickup",
      "purge_note",
      "preview_delete_directory_member",
      "read_note",
      "recall",
      "rename_label",
      "replay_failed_webhook_deliveries",
      "remove_group_member",
      "remove_watcher",
      "reopen_note",
      "restore_note",
      "retry_webhook_delivery",
      "revoke_grandfathered_lan_http",
      "rotate_api_key",
      "search_notes",
      "set_project",
      "set_tags",
      "sweep_overdue",
      "test_directory_webhook",
      "test_global_webhook",
      "test_group_webhook",
      "unlink_records",
      "update_directory_member",
      "update_group",
      "update_note",
      "update_project",
    ].sort();
    expect(names).toEqual(expected);
  });

  it("manages assignment groups, projects, and normalizes case-insensitively", async () => {
    const cg = await registry.callTool(
      "create_group",
      { name: "Backend Team", description: "API and DB work" },
      ctxBotA,
    );
    expect(cg.isError).toBeFalsy();

    const lg = await registry.callTool("list_groups", {}, ctxBotA);
    expect(lg.text).toContain("Backend Team");

    const ug = await registry.callTool(
      "update_group",
      { id: "backend-team", description: "Core services", expected_version: (await store.listGroups()).find((group) => group.slug === "backend-team")?.version },
      ctxBotA,
    );
    expect(ug.isError).toBeFalsy();

    const cp = await registry.callTool(
      "create_project",
      { name: "Platform Core", description: "Main backend" },
      ctxBotA,
    );
    expect(cp.isError).toBeFalsy();

    // Leave handoff using lowercase/different casing — must normalize to canonical group & project names
    const ho = await registry.callTool(
      "leave_handoff",
      {
        project: "platform core",
        title: "Add health endpoint",
        body: "Implement /healthz with DB ping.",
        for: "backend team",
        left_to_do: "Add unit test\nUpdate docs",
      },
      ctxBotA,
    );
    expect(ho.isError).toBeFalsy();
    const noteId = ho.target!;
    const note = await store.getNoteById(noteId);
    expect(note?.project).toBe("Platform Core");
    expect(note?.audience).toBe("Backend Team");
    expect(note?.source).toBe("Agent Alpha");
    expect(note?.priority).toBe("normal");

    // Pickup -> Claim -> Complete -> Reopen lifecycle
    const picked = await registry.callTool("pickup", { project: "Platform Core" }, ctxBotB);
    expect(picked.text).toContain("Add health endpoint");

    const unbound = await registry.callTool("claim", { name: noteId, expected_version: (await store.getNoteById(noteId))?.version }, ctxBotB);
    expect(unbound.isError).toBe(true);
    expect(unbound.text).toContain("not bound to a Directory member");
    expect(unbound.text).not.toMatch(/not found/i);

    const backend = await store.createMember({ name: "Backend Team", handle: "backend-team", kind: "bot" });
    const claimed = await registry.callTool("claim", { name: noteId, expected_version: (await store.getNoteById(noteId))?.version }, {
      identity: { ...ctxBotB.identity, memberId: backend.id },
    });
    expect(claimed.isError).toBeFalsy();
    expect(claimed.text).toContain("backend-team");

    const completed = await registry.callTool(
      "complete",
      { name: "Add health endpoint", note: "Shipped in commit abc123", expected_version: (await store.getNoteById(noteId))?.version },
      ctxBotB,
    );
    expect(completed.isError).toBeFalsy();

    const pickedAfterDone = await registry.callTool("pickup", { for: "Backend Team" }, ctxBotB);
    expect(pickedAfterDone.text).toContain("No open handoffs");

    const reopened = await registry.callTool("reopen_note", { id: noteId, expected_version: (await store.getNoteById(noteId))?.version }, ctxBotA);
    expect(reopened.text).toContain("Reopened");
    const afterReopen = await store.getNoteById(noteId);
    expect(afterReopen?.status).toBe("open");
    expect(afterReopen?.assignedToId).toBe(backend.id);

    // Archive project & delete temporary group
    const ap = await registry.callTool("archive_project", { id: "Platform Core", expected_version: (await store.listProjects(true)).find((project) => project.name === "Platform Core")?.version }, ctxBotA);
    expect(ap.text).toContain("Archived");

    // Leave handoff with no project passed — must succeed and default to Inbox
    const inboxHo = await registry.callTool(
      "leave_handoff",
      {
        title: "Quick triage item",
        body: "Check logs after deploy.",
        for: "Backend Team",
      },
      ctxBotA,
    );
    expect(inboxHo.isError).toBeFalsy();
    const inboxNote = await store.getNoteById(inboxHo.target!);
    expect(inboxNote?.project).toBe("Inbox");
    expect(inboxNote?.audience).toBe("Backend Team");

    const tempGroup = await registry.callTool("create_group", { name: "Temp Queue" }, ctxBotA);
    expect(tempGroup.isError).toBeFalsy();
    const dg = await registry.callTool("delete_group", { id: "Temp Queue", expected_version: (await store.listGroups()).find((group) => group.name === "Temp Queue")?.version }, ctxBotA);
    expect(dg.text).toContain("Deleted");
  });

  it("supports note CRUD, search, daily notes, trash/restore, and export/import", async () => {
    const created = await registry.callTool(
      "create_note",
      { title: "Architecture Plan", body: "Initial draft\n- [ ] Review schema", project: "Docs", tags: ["rfc"], priority: "high" },
      ctxBotA,
    );
    const id = created.target!;
    expect((await store.getNoteById(id))?.priority).toBe("high");

    await registry.callTool("append_to_note", { id, text: "Added section 2.", expected_version: (await store.getNoteById(id))?.version }, ctxBotA);
    await registry.callTool("add_to_named_note", { name: "Architecture Plan", text: "Added section 3.", expected_version: (await store.getNoteById(id))?.version }, ctxBotA);
    await registry.callTool("set_tags", { id, tags: ["rfc", "v1"], expected_version: (await store.getNoteById(id))?.version }, ctxBotA);
    await registry.callTool("set_project", { id, project: "Engineering", expected_version: (await store.getNoteById(id))?.version }, ctxBotA);

    const got = await registry.callTool("get_note", { id }, ctxBotA);
    expect(got.text).toContain("Added section 3.");
    expect(got.text).toContain("Engineering");
    expect(got.text).toContain("space_id: spc_default");
    expect(got.text).toContain("space_slug: default");

    const readRes = await registry.callTool("read_note", { name: "Architecture Plan" }, ctxBotA);
    expect(readRes.text).toContain("Architecture Plan");

    const searchRes = await registry.callTool("search_notes", { query: "section 2" }, ctxBotA);
    expect(searchRes.text).toContain("Architecture Plan");

    const recallRes = await registry.callTool("recall", { query: "Architecture" }, ctxBotA);
    expect(recallRes.text).toContain("Architecture Plan");

    const openTasksRes = await registry.callTool("open_tasks", {}, ctxBotA);
    expect(openTasksRes.text).toContain("Review schema");

    const briefingRes = await registry.callTool("briefing", {}, ctxBotA);
    expect(briefingRes.text).toContain("Board summary");

    const dailyRes = await registry.callTool("open_daily_note", { day: "2026-12-23" }, ctxBotA);
    expect(dailyRes.text).toContain("2026-12-23");

    const captureRes = await registry.callTool(
      "capture",
      { text: "Remember to benchmark queries", project: "Engineering" },
      ctxBotA,
    );
    expect(captureRes.isError).toBeFalsy();

    // Trash & restore
    await registry.callTool("delete_note", { id, expected_version: (await store.getNoteById(id))?.version }, ctxBotA);
    const listActive = await registry.callTool("list_notes", { project: "Engineering" }, ctxBotA);
    expect(listActive.text).not.toContain(id);
    await registry.callTool("restore_note", { id, expected_version: (await store.getNoteById(id))?.version }, ctxBotA);

    // Export & Import
    const exported = await registry.callTool("export_board", {}, ctxBotA);
    const parsed = JSON.parse(exported.text) as { notes: Record<string, unknown>[] };
    expect(parsed.notes.length).toBeGreaterThanOrEqual(3);

    const impRes = await registry.callTool(
      "import_board",
      {
        notes: [
          ...parsed.notes,
          {
            id: "imported-note-1",
            title: "Imported Card",
            body: "From backup",
            project: "Imports",
            folder: "Notes",
            tags: ["backup"],
            kind: "note",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
      ctxBotA,
    );
    expect(impRes.text).toContain("1 imported");
    expect(impRes.text).toContain("skipped");
  });

  it("dispatches encrypted global and per-group webhooks on note changes", async () => {
    const received: { path: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        received.push({
          path: req.url ?? "/",
          auth: req.headers.authorization,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      await store.saveHook({
        name: "Global Hook",
        url: `http://127.0.0.1:${port}/global`,
        bearer: "global-secret-123",
        environment: "all",
      });

      await store.createGroup({
        name: "QA Team",
        description: "Testing queue",
        webhookUrl: `http://127.0.0.1:${port}/qa`,
        webhookBearer: "qa-secret-456",
      });

      await store.notifyNoteChange({
        id: "note-webhook-test",
        event: "created",
        title: "Verify release",
        status: "open",
        for: "QA Team",
        project: "Release",
      });

      const globalHit = received.find((r) => r.path === "/global");
      const qaHit = received.find((r) => r.path === "/qa");
      expect(globalHit?.auth).toBe("Bearer global-secret-123");
      expect(globalHit?.body.title).toBe("Verify release");
      expect(qaHit?.auth).toBe("Bearer qa-secret-456");
      expect(qaHit?.body.for).toBe("QA Team");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("suppresses per-record webhooks during restore and records one completion per Space", async () => {
    store.lastRestoreCompletedSpaces = [];
    store.beginBackupRestore();
    await store.notifyNoteChange({
      id: "restore-note",
      event: "created",
      title: "Should stay quiet",
      status: "open",
      for: "",
      project: "Inbox",
    });
    await store.afterBackupRestore("spc_default");
    await store.afterBackupRestore("spc_alpha");
    store.endBackupRestore();
    expect(store.lastRestoreCompletedSpaces).toEqual(["spc_default", "spc_alpha"]);
  });
});
