import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders, browserHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start() {
  const instance = await createOpenMcpApp({
    pgliteDataDir: mkdtempSync(join(tmpdir(), "omcp-reset-")),
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

async function addSpace(instance: OpenMcpAppInstance, name: string, slug: string) {
  const created = await instance.app.request("http://127.0.0.1/api/spaces", {
    method: "POST",
    headers: adminHeaders({ origin: "http://127.0.0.1" }),
    body: JSON.stringify({ name, slug }),
  });
  expect(created.status).toBe(201);
  return (await created.json() as { space: { id: string; name: string; slug: string } }).space;
}

describe("POST /api/board/reset", () => {
  it("rejects a missing Space header, a wrong confirmation, and a missing Origin", async () => {
    const instance = await start();
    const missingSpace = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: (() => {
        const headers = adminHeaders();
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(missingSpace.status).toBe(400);
    expect(await missingSpace.json()).toMatchObject({ code: "space_required" });

    const wrong = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: adminHeaders({ "x-open-mcp-space": "spc_default" }),
      body: JSON.stringify({ scope: "space", confirm: "RESET" }),
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: "confirm_required" });

    const noOrigin = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: { "content-type": "application/json", "x-open-mcp-space": "spc_default" },
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(noOrigin.status).toBe(403);

    const anonymous = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: browserHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": "spc_default" }),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(anonymous.status).toBe(401);
  });

  it("resets the current Space after a typed confirmation and writes an audit row", async () => {
    const instance = await start();
    const created = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ title: "Reset me", kind: "task", body: "gone" }),
    });
    expect(created.status).toBe(201);

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: adminHeaders({ "x-open-mcp-space": "spc_default", origin: "http://127.0.0.1" }),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(reset.status).toBe(200);
    const resetBody = await reset.json() as Record<string, unknown>;
    expect(resetBody.backupPath).toBeUndefined();
    expect(JSON.stringify(resetBody)).not.toMatch(/[\\/].*pre_reset/);
    expect(typeof resetBody.backup).toBe("string");
    const listed = await instance.app.request("http://127.0.0.1/api/board", { headers: adminHeaders({ "x-open-mcp-space": "spc_default" }) });
    const body = await listed.json() as { notes: { title: string }[] };
    expect(body.notes.some((note) => note.title === "Reset me")).toBe(false);

    const audit = await instance.db.query<{ action: string; space_id: string }>(
      "select action, space_id from admin_audit_log where action = 'space_reset'",
    );
    expect(audit.rows[0]).toMatchObject({ action: "space_reset", space_id: "board" });
  });

  it("leaves Work records, keys, labels, and hooks untouched when Default is reset", async () => {
    const instance = await start();
    const work = await addSpace(instance, "Work", "work");
    const workHeaders = adminHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": work.id });

    const note = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: workHeaders,
      body: JSON.stringify({ title: "Work stays", kind: "task", body: "keep", tags: ["ops"] }),
    });
    expect(note.status).toBe(201);

    const key = await instance.app.request("http://127.0.0.1/api/keys", {
      method: "POST",
      headers: workHeaders,
      body: JSON.stringify({ label: "work-bot" }),
    });
    expect(key.status).toBe(201);
    const keyId = (await key.json() as { key: { id: string } }).key.id;

    const hook = await instance.app.request("http://127.0.0.1/api/hooks", {
      method: "POST",
      headers: workHeaders,
      body: JSON.stringify({ name: "Work hook", url: "https://example.com/work-hook" }),
    });
    expect(hook.status).toBe(201);

    const defaultNote = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ title: "Default gone", kind: "task", body: "wipe" }),
    });
    expect(defaultNote.status).toBe(201);

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": "default" }),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(reset.status).toBe(200);

    const workBoard = await instance.app.request("http://127.0.0.1/api/board", { headers: workHeaders });
    const workBody = await workBoard.json() as { notes: { title: string; tags?: string[] }[] };
    expect(workBody.notes.some((row) => row.title === "Work stays")).toBe(true);

    const workKeys = await instance.app.request("http://127.0.0.1/api/keys", { headers: workHeaders });
    const keys = (await workKeys.json() as { keys: { id: string }[] }).keys;
    expect(keys.some((row) => row.id === keyId)).toBe(true);

    const workHooks = await instance.app.request("http://127.0.0.1/api/hooks", { headers: workHeaders });
    const hooks = (await workHooks.json() as { hooks: { name: string }[] }).hooks;
    expect(hooks.some((row) => row.name === "Work hook")).toBe(true);

    const tagged = await instance.db.query<{ tags: string }>(
      "select tags from board_notes where space_id = $1 and title = $2",
      [work.id, "Work stays"],
    );
    expect(tagged.rows[0]?.tags ?? "").toMatch(/ops/);
  });

  it("resets a non-default Space by slug and succeeds when a record has a watcher", async () => {
    const instance = await start();
    const work = await addSpace(instance, "Work", "work");
    const workHeaders = adminHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": "work" });

    const member = await instance.app.request("http://127.0.0.1/api/directory", {
      method: "POST",
      headers: workHeaders,
      body: JSON.stringify({ name: "Watcher", handle: "watcher", kind: "user" }),
    });
    expect(member.status).toBe(201);
    const memberId = (await member.json() as { member: { id: string } }).member.id;

    const created = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: workHeaders,
      body: JSON.stringify({ title: "Watched", kind: "task", body: "watch me", watch_list: [memberId] }),
    });
    expect(created.status).toBe(201);
    const noteId = (await created.json() as { note: { id: string } }).note.id;
    const watchers = await instance.db.query("select member_id from record_watchers where record_id = $1", [noteId]);
    expect(watchers.rows.length).toBeGreaterThan(0);

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: workHeaders,
      body: JSON.stringify({ scope: "space", confirm: "Work" }),
    });
    expect(reset.status).toBe(200);
    const listed = await instance.app.request("http://127.0.0.1/api/board", { headers: workHeaders });
    const body = await listed.json() as { notes: { title: string }[] };
    expect(body.notes.some((row) => row.title === "Watched")).toBe(false);
    expect(work.id).toBeTruthy();
  });

  it("resets the whole Board without a Space header and removes extra Spaces and OAuth clients", async () => {
    const instance = await start();
    await addSpace(instance, "Work", "work");
    await instance.db.query(
      `insert into mcp_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method)
       values ('client-reset', 'Reset Client', '["https://example.com/cb"]', 'none')`,
    );

    const missingConfirm = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: (() => {
        const headers = adminHeaders({ origin: "http://127.0.0.1" });
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
      body: JSON.stringify({ scope: "board", confirm: "Default" }),
    });
    expect(missingConfirm.status).toBe(400);

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: (() => {
        const headers = adminHeaders({ origin: "http://127.0.0.1" });
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
      body: JSON.stringify({ scope: "board", confirm: "RESET" }),
    });
    expect(reset.status).toBe(200);
    const resetBody = await reset.json() as Record<string, unknown>;
    expect(resetBody.backupPath).toBeUndefined();
    expect(typeof resetBody.backup).toBe("string");

    const spaces = await instance.db.query<{ id: string }>("select id from spaces");
    expect(spaces.rows.map((row) => row.id)).toEqual(["spc_default"]);
    const clients = await instance.db.query("select client_id from mcp_oauth_clients");
    expect(clients.rows).toHaveLength(0);
  });

  it("rejects a browser reset with a bad Origin", async () => {
    const instance = await start();
    const login = await instance.app.request("http://127.0.0.1/api/auth/login", {
      method: "POST",
      headers: browserHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const res = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        origin: "https://evil.example",
        "x-open-mcp-space": "spc_default",
      },
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(res.status).toBe(403);
  });

  it("cancels pending deliveries in the reset Space and leaves the other Space", async () => {
    const instance = await start();
    const work = await addSpace(instance, "Work", "work");
    await instance.db.query(
      `insert into webhook_deliveries
         (id, target_type, target_id, target_name, target_url, event, record_id, ok, attempt_count, space_id, status)
       values
         ('del-default', 'global', 'hook-default', 'Default hook', 'https://example.com/default', 'created', '', false, 0, 'spc_default', 'pending'),
         ('del-work', 'global', 'hook-work', 'Work hook', 'https://example.com/work', 'created', '', false, 0, $1, 'pending')`,
      [work.id],
    );

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": "spc_default" }),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(reset.status).toBe(200);
    const rows = await instance.db.query<{ id: string; status: string; dead_reason: string | null }>(
      "select id, status, dead_reason from webhook_deliveries order by id",
    );
    expect(rows.rows.find((row) => row.id === "del-default")).toBeUndefined();
    expect(rows.rows.find((row) => row.id === "del-work")).toMatchObject({ status: "pending" });
  });

  it("cancels every delivery and deletes hooks on a Board reset", async () => {
    const instance = await start();
    const work = await addSpace(instance, "Work", "work");
    const hook = await instance.app.request("http://127.0.0.1/api/hooks", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": work.id }),
      body: JSON.stringify({ name: "Work hook", url: "https://example.com/work-hook" }),
    });
    expect(hook.status).toBe(201);
    await instance.db.query(
      `insert into webhook_deliveries
         (id, target_type, target_id, target_name, target_url, event, record_id, ok, attempt_count, space_id, status)
       values
         ('del-board-default', 'global', 'hook-default', 'Default hook', 'https://example.com/default', 'created', '', false, 0, 'spc_default', 'retrying'),
         ('del-board-work', 'global', 'hook-work', 'Work hook', 'https://example.com/work', 'created', '', false, 0, $1, 'pending')`,
      [work.id],
    );

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: (() => {
        const headers = adminHeaders({ origin: "http://127.0.0.1" });
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
      body: JSON.stringify({ scope: "board", confirm: "RESET" }),
    });
    expect(reset.status).toBe(200);
    const deliveries = await instance.db.query("select id from webhook_deliveries");
    expect(deliveries.rows).toHaveLength(0);
    const hooks = await instance.db.query("select id from note_hooks");
    expect(hooks.rows).toHaveLength(0);
  });
});
