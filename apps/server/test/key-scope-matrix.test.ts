import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mcpScopeFor, restScopeFor, type RequiredScope } from "@open-mcp/core";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import {
  adminJson,
  createKey,
  fillRoute,
  keyJson,
  mcpCall,
  startScopeApp,
  TEST_ADMIN_PASSWORD,
} from "./key-scope-helpers.js";

function collectRestRoutes(source: string): { method: string; path: string }[] {
  const routes: { method: string; path: string }[] = [];
  const re = /app\.(get|post|patch|put|delete)\("([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    const path = match[2];
    if (path === "*" || path === "/") continue;
    routes.push({ method: match[1].toUpperCase(), path });
  }
  return routes;
}

const READ_MCP = [
  "list_directory",
  "list_groups",
  "list_group_members",
  "list_projects",
  "list_notes",
  "get_note",
  "read_note",
  "search_notes",
  "recall",
  "briefing",
  "open_tasks",
  "pickup",
  "list_activity",
  "list_record_links",
  "list_subtasks",
  "list_changes",
];

const WRITE_MCP = [
  "create_note",
  "update_note",
  "append_to_note",
  "add_to_named_note",
  "capture",
  "leave_handoff",
  "claim",
  "complete",
  "reopen_note",
  "add_comment",
  "set_project",
  "set_tags",
  "add_watcher",
  "remove_watcher",
  "link_records",
  "unlink_records",
  "delete_note",
  "restore_note",
  "bulk_update_notes",
  "open_daily_note",
];

const ADMIN_MCP = [
  "export_board",
  "import_board",
  "purge_note",
  "list_admin_audit",
  "list_webhook_deliveries",
  "list_global_webhooks",
  "preview_delete_directory_member",
  "test_directory_webhook",
  "test_group_webhook",
  "test_global_webhook",
  "sweep_overdue",
  "create_directory_member",
  "update_directory_member",
  "delete_directory_member",
  "create_group",
  "update_group",
  "delete_group",
  "add_group_member",
  "remove_group_member",
  "create_project",
  "update_project",
  "archive_project",
  "restore_project",
  "create_label",
  "rename_label",
  "delete_label",
  "create_global_webhook",
  "update_global_webhook",
  "delete_global_webhook",
  "retry_webhook_delivery",
  "replay_failed_webhook_deliveries",
  "revoke_grandfathered_lan_http",
  "get_settings",
  "update_settings",
  "create_api_key",
  "update_api_key",
  "revoke_api_key",
  "delete_api_key",
  "rotate_api_key",
  "list_spaces",
  "create_space",
  "update_space",
  "delete_space",
  "preview_delete_space",
  "list_backups",
  "create_backup",
  "restore_backup",
  "delete_backup",
];

describe("key scope matrix for every route and tool", () => {
  let instance: OpenMcpAppInstance;
  let readToken: string;
  let writeToken: string;
  let recordId: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    readToken = (await createKey(instance, { label: "matrix-reader", access: "read" })).token;
    writeToken = (await createKey(instance, { label: "matrix-writer", access: "write" })).token;
    const created = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Matrix record", tags: ["matrix"] }),
    });
    recordId = (created.body.note as { id: string }).id;
  });

  afterAll(async () => {
    await instance.close();
  });

  it("assigns the conventions scope to every registered REST route", () => {
    const source = readFileSync(resolve(process.cwd(), "apps/server/src/server/app.ts"), "utf8");
    const missing = collectRestRoutes(source).filter((route) => !restScopeFor(route.method, route.path));
    expect(missing).toEqual([]);
  });

  it("assigns the conventions scope to every registered MCP tool", () => {
    const missing = instance.registry.listDescriptors()
      .map((tool) => tool.name)
      .filter((name) => !mcpScopeFor(name));
    expect(missing).toEqual([]);
    for (const name of READ_MCP) {
      if (instance.registry.listDescriptors().some((tool) => tool.name === name)) {
        expect(mcpScopeFor(name), name).toBe("read");
      }
    }
    for (const name of WRITE_MCP) {
      if (instance.registry.listDescriptors().some((tool) => tool.name === name)) {
        expect(mcpScopeFor(name), name).toBe("write");
      }
    }
    for (const name of ADMIN_MCP) {
      if (instance.registry.listDescriptors().some((tool) => tool.name === name)) {
        expect(mcpScopeFor(name), name).toBe("admin");
      }
    }
  });

  it("lets a read-only key call every read REST route and rejects writes with scope_read_only", async () => {
    const source = readFileSync(resolve(process.cwd(), "apps/server/src/server/app.ts"), "utf8");
    for (const route of collectRestRoutes(source)) {
      const required = restScopeFor(route.method, route.path) as RequiredScope | null;
      if (!required || required === "public") continue;
      const path = fillRoute(route.path, { id: recordId, name: "matrix" });
      if (path === "/api/events") {
        const controller = new AbortController();
        const stream = await instance.app.request("http://127.0.0.1:3000/api/events", {
          headers: { authorization: `Bearer ${readToken}` },
          signal: controller.signal,
        });
        expect(stream.status, "GET /api/events").toBe(200);
        controller.abort();
        continue;
      }
      const init: RequestInit = route.method === "GET" ? {} : { method: route.method, body: "{}" };
      const result = await keyJson(instance, readToken, path, init);
      if (required === "read") {
        expect(result.res.status, `${route.method} ${route.path}`).not.toBe(403);
        expect(result.body.code, `${route.method} ${route.path}`).not.toBe("scope_read_only");
      } else if (required === "write" || required === "admin") {
        expect(result.res.status, `${route.method} ${route.path}`).toBe(403);
        expect(result.body, `${route.method} ${route.path}`).toMatchObject({
          error: "This key is read-only.",
          code: "scope_read_only",
        });
      } else if (required === "session") {
        if (route.path === "/api/auth/password") {
          expect(result.res.status, `${route.method} ${route.path}`).toBeGreaterThanOrEqual(400);
          expect(result.res.status, `${route.method} ${route.path}`).not.toBe(200);
        } else {
          expect(result.res.status, `${route.method} ${route.path}`).toBe(403);
          expect(result.body.code, `${route.method} ${route.path}`).toBe("admin_required");
        }
      }
    }
  });

  it("lets a write key call write REST routes and rejects admin routes with admin_required", async () => {
    const source = readFileSync(resolve(process.cwd(), "apps/server/src/server/app.ts"), "utf8");
    for (const route of collectRestRoutes(source)) {
      const required = restScopeFor(route.method, route.path) as RequiredScope | null;
      if (!required || required === "public") continue;
      const path = fillRoute(route.path, { id: recordId, name: "matrix" });
      if (path === "/api/events") {
        const controller = new AbortController();
        const stream = await instance.app.request("http://127.0.0.1:3000/api/events", {
          headers: { authorization: `Bearer ${writeToken}` },
          signal: controller.signal,
        });
        expect(stream.status, "GET /api/events").toBe(200);
        controller.abort();
        continue;
      }
      const init: RequestInit = route.method === "GET" ? {} : { method: route.method, body: "{}" };
      const result = await keyJson(instance, writeToken, path, init);
      if (route.path === "/api/auth/password") {
        expect(result.res.status, `${route.method} ${route.path}`).toBeGreaterThanOrEqual(400);
        expect(result.res.status, `${route.method} ${route.path}`).not.toBe(200);
      } else if (required === "admin" || required === "session") {
        expect(result.res.status, `${route.method} ${route.path}`).toBe(403);
        expect(result.body, `${route.method} ${route.path}`).toMatchObject({
          error: "This action requires admin.",
          code: "admin_required",
        });
      } else {
        expect(result.body.code, `${route.method} ${route.path}`).not.toBe("admin_required");
        expect(result.body.code, `${route.method} ${route.path}`).not.toBe("scope_read_only");
      }
    }
  });

  it("enforces read, write, and admin MCP tools for read-only and write keys", async () => {
    const registered = new Set(instance.registry.listDescriptors().map((tool) => tool.name));

    for (const name of READ_MCP) {
      if (!registered.has(name)) continue;
      const args = name === "get_note" || name === "list_activity" || name === "list_record_links" || name === "list_subtasks"
        ? { id: recordId }
        : name === "read_note"
          ? { name: recordId }
          : name === "search_notes" || name === "recall"
            ? { query: "Matrix" }
            : name === "list_group_members"
              ? { id: "missing-group" }
              : {};
      const read = await mcpCall(instance, readToken, name, args);
      expect(read.body.error?.data?.code, name).not.toBe("scope_read_only");
      expect(read.body.error?.data?.code, name).not.toBe("admin_required");
    }

    for (const name of WRITE_MCP) {
      if (!registered.has(name)) continue;
      const read = await mcpCall(instance, readToken, name, { id: recordId, title: "Nope", name: "Nope", text: "x" });
      expect(read.body.error?.code, name).toBe(-32003);
      expect(read.body.error?.data?.code, name).toBe("scope_read_only");
      expect(read.body.error?.message, name).toBe("This key is read-only.");
    }

    for (const name of ADMIN_MCP) {
      if (!registered.has(name)) continue;
      const read = await mcpCall(instance, readToken, name, { id: recordId, name: "matrix" });
      expect(read.body.error?.code, name).toBe(-32003);
      expect(read.body.error?.data?.code, name).toBe("scope_read_only");

      const write = await mcpCall(instance, writeToken, name, { id: recordId, name: "matrix" });
      expect(write.body.error?.code, name).toBe(-32003);
      expect(write.body.error?.data?.code, name).toBe("admin_required");
      expect(write.body.error?.message, name).toBe("This action requires admin.");
    }
  });

  it("keeps public REST routes reachable without a key", async () => {
    for (const path of ["/api/health", "/api/config"]) {
      const res = await instance.app.request(`http://127.0.0.1:3000${path}`);
      expect(res.status, path).toBe(200);
    }
    const login = await instance.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
  });
});
