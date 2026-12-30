import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD } from "./admin-auth.js";
import { adminJson, createKey, keyJson } from "./key-scope-helpers.js";

const HOOK = "unit-test-secret-encryption-key-2026";
const HIDDEN = "payroll secret zebra";

describe("PR 8 routes honor key scopes", () => {
  let instance: OpenMcpAppInstance;
  let readToken: string;
  let writeToken: string;
  let writeKeyId: string;
  let hiddenId: string;
  let visibleId: string;

  beforeAll(async () => {
    instance = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      hookSecret: HOOK,
    });
    const visibleProject = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Visible Probe" }),
    });
    const hiddenProject = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Hidden Probe" }),
    });
    expect(visibleProject.res.status).toBe(201);
    expect(hiddenProject.res.status).toBe(201);
    const visible = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Visible probe record", project: "Visible Probe", kind: "task" }),
    });
    const hidden = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: HIDDEN, body: "classified", project: "Hidden Probe", kind: "task" }),
    });
    visibleId = String((visible.body.note as { id: string }).id);
    hiddenId = String((hidden.body.note as { id: string }).id);
    const projectId = String((visibleProject.body.project as { id: string }).id);
    const reader = await createKey(instance, { label: "probe-reader", access: "read", projectIds: [projectId] });
    const writer = await createKey(instance, { label: "probe-writer", access: "write", projectIds: [projectId] });
    readToken = reader.token;
    writeToken = writer.token;
    writeKeyId = writer.id;
  });

  afterAll(async () => {
    await instance.close();
  });

  const adminRoutes: { method: string; path: string; body?: string }[] = [
    { method: "POST", path: "/api/board/reset", body: JSON.stringify({ scope: "space", confirm: "Default" }) },
    { method: "POST", path: "/api/keys/:id/rotate" },
    { method: "POST", path: "/api/keys/:id/revoke" },
    { method: "GET", path: "/api/allowed-hosts" },
    { method: "POST", path: "/api/allowed-hosts", body: JSON.stringify({ host: "example.test" }) },
    { method: "PATCH", path: "/api/public-url", body: JSON.stringify({ publicUrl: "https://example.test" }) },
    { method: "GET", path: "/api/sessions" },
    { method: "DELETE", path: "/api/sessions" },
    { method: "GET", path: "/api/audit" },
    { method: "POST", path: "/api/directory", body: JSON.stringify({ name: "Probe Bot", handle: "probe-bot", kind: "bot" }) },
    { method: "POST", path: "/api/connect/test", body: JSON.stringify({}) },
    { method: "GET", path: "/api/first-run" },
    { method: "PATCH", path: "/api/first-run", body: JSON.stringify({ step: "password" }) },
  ];

  it("returns 403 for scoped keys on PR 8 admin and session routes", async () => {
    for (const route of adminRoutes) {
      const path = route.path.replace(":id", writeKeyId);
      const init: RequestInit = route.method === "GET" ? {} : { method: route.method, body: route.body ?? "{}" };
      for (const token of [readToken, writeToken]) {
        const result = await keyJson(instance, token, path, init);
        expect(result.res.status, `${route.method} ${route.path}`).toBe(403);
        expect(["admin_required", "scope_read_only"]).toContain(result.body.code);
        expect(JSON.stringify(result.body)).not.toContain(hiddenId);
        expect(JSON.stringify(result.body).toLowerCase()).not.toContain(HIDDEN);
      }
    }
  });

  it("redacts a hidden record from scoped reads and version conflicts", async () => {
    const listed = await keyJson(instance, writeToken, "/api/board");
    expect(listed.res.status).toBe(200);
    expect(listed.text).not.toContain(hiddenId);
    expect(listed.text.toLowerCase()).not.toContain(HIDDEN);

    const hidden = await keyJson(instance, writeToken, `/api/board/${hiddenId}`);
    expect(hidden.res.status).toBe(404);
    expect(hidden.body).toEqual({ error: "not_found", code: "not_found" });

    const visible = await keyJson(instance, writeToken, `/api/board/${visibleId}`);
    expect(visible.res.status).toBe(200);
    const version = (visible.body.note as { version: number }).version;
    const stale = await keyJson(instance, writeToken, `/api/board/${visibleId}`, {
      method: "PATCH",
      headers: { "If-Match": `"${version + 5}"` },
      body: JSON.stringify({ title: "stale" }),
    });
    expect(stale.res.status).toBe(409);
    expect(stale.body.code).toBe("version_conflict");
    expect(JSON.stringify(stale.body)).not.toContain(hiddenId);
    expect(JSON.stringify(stale.body).toLowerCase()).not.toContain(HIDDEN);

    const missingRes = await instance.app.request(`http://127.0.0.1:3000/api/board/${visibleId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${writeToken}` },
      body: JSON.stringify({ title: "no version" }),
    });
    const missing = { res: missingRes, body: await missingRes.json() as Record<string, unknown> };
    expect(missing.res.status).toBe(428);
    expect(missing.body.code).toBe("version_required");
  });
});
