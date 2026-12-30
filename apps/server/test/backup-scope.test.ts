import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import { adminJson, createKey, keyJson, mcpCall, startScopeApp } from "./key-scope-helpers.js";

const HIDDEN_TITLE = "scoped backup secret card";

describe("scoped keys cannot read backup or import record data", () => {
  let instance: OpenMcpAppInstance;
  let scopedToken: string;
  let hiddenId: string;
  let backupId: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "payroll" }) });
    const hidden = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: HIDDEN_TITLE, body: "classified backup body", tags: ["payroll"], kind: "task" }),
    });
    hiddenId = (hidden.body.note as { id: string }).id;
    const created = await adminJson(instance, "/api/backups", { method: "POST", body: "{}" });
    backupId = (created.body.backup as { id: string }).id;
    scopedToken = (await createKey(instance, { label: "pub-writer", access: "write", labelNames: ["pub"] })).token;
  });

  afterAll(async () => {
    await instance.close();
  });

  function leaksRecord(payload: unknown): boolean {
    const text = JSON.stringify(payload);
    return text.includes(hiddenId) || text.includes(HIDDEN_TITLE) || text.includes("classified backup body");
  }

  it("returns 403 with no record data when a scoped key hits backup and import routes", async () => {
    const routes: Array<{ path: string; init?: RequestInit }> = [
      { path: "/api/backups" },
      { path: "/api/backups", init: { method: "POST", body: "{}" } },
      { path: "/api/backups/upload", init: { method: "POST", body: "{}" } },
      { path: `/api/backups/${backupId}/download` },
      { path: `/api/backups/${backupId}/restore?dry_run=1`, init: { method: "POST", body: "{}" } },
      { path: `/api/backups/${backupId}/restore`, init: { method: "POST", body: JSON.stringify({ confirm: true }) } },
      { path: `/api/backups/${backupId}/restore-cancel`, init: { method: "POST", body: "{}" } },
      { path: `/api/backups/${backupId}`, init: { method: "DELETE" } },
      { path: "/api/board/export" },
      {
        path: "/api/board/import",
        init: { method: "POST", body: JSON.stringify({ notes: [{ id: hiddenId, title: HIDDEN_TITLE, body: "classified backup body" }] }) },
      },
    ];
    for (const route of routes) {
      const result = await keyJson(instance, scopedToken, route.path, route.init);
      expect([403, 404], route.path).toContain(result.res.status);
      expect(leaksRecord(result.body), route.path).toBe(false);
      expect(result.text, route.path).not.toContain(HIDDEN_TITLE);
      expect(result.text, route.path).not.toContain(hiddenId);
    }
  });

  it("returns an admin error with no record data when a scoped key calls backup MCP tools", async () => {
    for (const name of ["list_backups", "create_backup", "restore_backup", "delete_backup"]) {
      const result = await mcpCall(instance, scopedToken, name, { id: backupId, dry_run: true });
      expect(result.body.error || result.body.result?.isError, name).toBeTruthy();
      expect(leaksRecord(result.body), name).toBe(false);
      expect(result.text, name).not.toContain(HIDDEN_TITLE);
      expect(result.text, name).not.toContain(hiddenId);
    }
  });
});
