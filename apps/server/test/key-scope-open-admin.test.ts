import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDbClient, mcpScopeFor, restScopeFor } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, TEST_ORIGIN } from "./admin-auth.js";
import { fillRoute, keyJson, mcpCall, withVersionHeaders } from "./key-scope-helpers.js";

const HIDDEN_TITLE = "payroll secret zebra";
const HOOK = "unit-test-secret-encryption-key-2026";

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

function leaksHidden(payload: unknown, hiddenId: string): boolean {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return text.includes(hiddenId) || text.toLowerCase().includes(HIDDEN_TITLE);
}

async function collectSse(
  instance: OpenMcpAppInstance,
  token: string,
  during: () => Promise<void>,
): Promise<string> {
  const controller = new AbortController();
  const stream = await instance.app.request("http://127.0.0.1:3000/api/events", {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  expect(stream.status).toBe(200);
  const reader = stream.body?.getReader();
  const chunks: string[] = [];
  const read = (async () => {
    if (!reader) return;
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value, { stream: true }));
    }
  })();
  await during();
  await Promise.race([read, new Promise((resolve) => setTimeout(resolve, 700))]);
  controller.abort();
  return chunks.join("");
}

async function startOpenAdminApp(): Promise<OpenMcpAppInstance> {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    return await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: TEST_ORIGIN,
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
      hookSecret: HOOK,
    });
  } finally {
    warn.mockRestore();
  }
}

async function startClosedAdminApp(): Promise<OpenMcpAppInstance> {
  return createOpenMcpApp({
    db: await createDbClient({ pgliteDataDir: "memory://" }),
    pgliteDataDir: "memory://",
    publicUrl: TEST_ORIGIN,
    adminPassword: TEST_ADMIN_PASSWORD,
    adminToken: "",
    insecureOpenAdmin: false,
    hookSecret: HOOK,
  });
}

async function openAdminJson(
  instance: OpenMcpAppInstance,
  path: string,
  init: RequestInit = {},
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: TEST_ORIGIN,
    "X-Open-MCP-Space": "spc_default",
    ...(init.headers as Record<string, string> | undefined),
  };
  const next = await withVersionHeaders(instance, path, init, headers);
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
    ...next,
    headers,
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { raw: text };
  }
  return { res, body, text };
}

async function passwordAdminJson(
  instance: OpenMcpAppInstance,
  path: string,
  init: RequestInit = {},
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
    "X-Open-MCP-Space": "spc_default",
    ...(init.headers as Record<string, string> | undefined),
  };
  const next = await withVersionHeaders(instance, path, init, headers);
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
    ...next,
    headers,
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { raw: text };
  }
  return { res, body, text };
}

type Mode = {
  name: "open-admin-on" | "open-admin-off";
  start: () => Promise<OpenMcpAppInstance>;
  admin: typeof openAdminJson;
};

const MODES: Mode[] = [
  { name: "open-admin-on", start: startOpenAdminApp, admin: openAdminJson },
  { name: "open-admin-off", start: startClosedAdminApp, admin: passwordAdminJson },
];

function adminRoutes(): { method: string; path: string }[] {
  const source = readFileSync(resolve(process.cwd(), "apps/server/src/server/app.ts"), "utf8");
  const routes = collectRestRoutes(source).filter((route) => {
    if (route.method === "GET" && route.path === "/api/settings") return true;
    return restScopeFor(route.method, route.path) === "admin";
  });
  if (!routes.some((route) => route.method === "GET" && route.path === "/api/settings")) {
    routes.push({ method: "GET", path: "/api/settings" });
  }
  return routes;
}

describe.each(MODES)("scoped keys with $name", (mode) => {
  let instance: OpenMcpAppInstance;
  let visibleId: string;
  let hiddenId: string;
  let readToken: string;
  let writeToken: string;
  let writeKeyId: string;
  let revokedToken: string;

  beforeAll(async () => {
    instance = await mode.start();
    const config = await instance.app.request("http://127.0.0.1:3000/api/config");
    expect(await config.json()).toMatchObject({
      insecureOpenAdmin: mode.name === "open-admin-on",
    });

    const visibleProject = await mode.admin(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Visible Open Admin" }),
    });
    expect(visibleProject.res.status).toBe(201);
    const hiddenProject = await mode.admin(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Hidden Open Admin" }),
    });
    expect(hiddenProject.res.status).toBe(201);
    await mode.admin(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "pub" }) });
    await mode.admin(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "payroll" }) });

    const visible = await mode.admin(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Visible open-admin record",
        project: "Visible Open Admin",
        tags: ["pub"],
        kind: "task",
      }),
    });
    visibleId = (visible.body.note as { id: string }).id;

    const hidden = await mode.admin(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: HIDDEN_TITLE,
        body: "classified payroll body",
        project: "Hidden Open Admin",
        tags: ["payroll"],
        kind: "task",
      }),
    });
    hiddenId = (hidden.body.note as { id: string }).id;

    const projectId = (visibleProject.body.project as { id: string }).id;
    const reader = await mode.admin(instance, "/api/keys", {
      method: "POST",
      body: JSON.stringify({
        label: `${mode.name}-reader`,
        access: "read",
        projectIds: [projectId],
      }),
    });
    expect(reader.res.status).toBe(201);
    readToken = String(reader.body.token);

    const writer = await mode.admin(instance, "/api/keys", {
      method: "POST",
      body: JSON.stringify({
        label: `${mode.name}-writer`,
        access: "write",
        projectIds: [projectId],
      }),
    });
    expect(writer.res.status).toBe(201);
    writeToken = String(writer.body.token);
    writeKeyId = String((writer.body.key as { id: string }).id);

    const doomed = await mode.admin(instance, "/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: `${mode.name}-revoked`, projectIds: [projectId] }),
    });
    revokedToken = String(doomed.body.token);
    const revoked = await mode.admin(instance, `/api/keys/${(doomed.body.key as { id: string }).id}/revoke`, {
      method: "POST",
      body: "{}",
    });
    expect(revoked.res.status).toBe(200);
  });

  afterAll(async () => {
    await instance.close();
  });

  it("denies every admin route for scoped read and write keys", async () => {
    for (const route of adminRoutes()) {
      const path = fillRoute(route.path, { id: writeKeyId, name: "pub", memberId: "missing-member" });
      const init: RequestInit = route.method === "GET" ? {} : { method: route.method, body: "{}" };

      const write = await keyJson(instance, writeToken, path, init);
      expect(write.res.status, `${mode.name} write ${route.method} ${route.path}`).toBe(403);
      expect(write.body, `${mode.name} write ${route.method} ${route.path}`).toMatchObject({
        error: "This action requires admin.",
        code: "admin_required",
      });
      expect(leaksHidden(write.body, hiddenId), `${mode.name} write ${route.method} ${route.path}`).toBe(false);

      const read = await keyJson(instance, readToken, path, init);
      expect(read.res.status, `${mode.name} read ${route.method} ${route.path}`).toBe(403);
      expect(["admin_required", "scope_read_only"], `${mode.name} read ${route.method} ${route.path}`)
        .toContain(read.body.code);
      expect(leaksHidden(read.body, hiddenId), `${mode.name} read ${route.method} ${route.path}`).toBe(false);
    }
  });

  it("denies every admin MCP tool for scoped keys, and treats get_settings as admin-only", async () => {
    const names = instance.registry.listDescriptors()
      .map((tool) => tool.name)
      .filter((name) => mcpScopeFor(name) === "admin" || name === "get_settings");
    expect(names).toContain("get_settings");
    for (const name of names) {
      const write = await mcpCall(instance, writeToken, name, { id: writeKeyId, name: "pub" });
      expect(write.body.error?.code, `${mode.name} write ${name}`).toBe(-32003);
      expect(write.body.error?.data?.code, `${mode.name} write ${name}`).toBe("admin_required");
      expect(write.body.error?.message, `${mode.name} write ${name}`).toBe("This action requires admin.");
      expect(leaksHidden(write.text, hiddenId), `${mode.name} write ${name}`).toBe(false);

      const read = await mcpCall(instance, readToken, name, { id: writeKeyId, name: "pub" });
      expect(read.body.error?.code, `${mode.name} read ${name}`).toBe(-32003);
      expect(["admin_required", "scope_read_only"], `${mode.name} read ${name}`)
        .toContain(read.body.error?.data?.code);
      expect(leaksHidden(read.text, hiddenId), `${mode.name} read ${name}`).toBe(false);
    }
  });

  it("does not leak the hidden record through list, get, search, events, export, or MCP", async () => {
    for (const token of [readToken, writeToken]) {
      const listed = await keyJson(instance, token, "/api/board");
      expect(listed.res.status).toBe(200);
      expect(leaksHidden(listed.body, hiddenId)).toBe(false);

      const got = await keyJson(instance, token, `/api/board/${hiddenId}`);
      expect(got.res.status).toBe(404);
      expect(got.body).toEqual({ error: "not_found", code: "not_found" });
      expect(leaksHidden(got.body, hiddenId)).toBe(false);

      const visible = await keyJson(instance, token, `/api/board/${visibleId}`);
      expect(visible.res.status).toBe(200);
      expect(leaksHidden(visible.body, hiddenId)).toBe(false);

      const exported = await keyJson(instance, token, "/api/board/export");
      expect(exported.res.status).toBe(403);
      expect(leaksHidden(exported.body, hiddenId)).toBe(false);
      if (token === writeToken) expect(exported.body.code).toBe("admin_required");

      for (const name of ["list_notes", "search_notes", "recall", "briefing", "open_tasks"] as const) {
        const args = name === "search_notes" || name === "recall" ? { query: "zebra" } : {};
        const result = await mcpCall(instance, token, name, args);
        expect(result.body.error, `${name}`).toBeUndefined();
        expect(leaksHidden(result.text, hiddenId), name).toBe(false);
      }
      const mcpGet = await mcpCall(instance, token, "get_note", { id: hiddenId });
      expect(mcpGet.body.error?.code).toBe(-32004);
      expect(mcpGet.body.error?.message).toBe("Not found.");
      expect(leaksHidden(mcpGet.text, hiddenId)).toBe(false);

      const mcpExport = await mcpCall(instance, token, "export_board");
      expect(mcpExport.body.error?.code).toBe(-32003);
      expect(leaksHidden(mcpExport.text, hiddenId)).toBe(false);
      if (token === writeToken) expect(mcpExport.body.error?.data?.code).toBe("admin_required");
    }

    const stream = await collectSse(instance, writeToken, async () => {
      await mode.admin(instance, `/api/board/${hiddenId}`, {
        method: "PATCH",
        body: JSON.stringify({ body: "classified payroll body updated" }),
      });
      await mode.admin(instance, `/api/board/${visibleId}`, {
        method: "PATCH",
        body: JSON.stringify({ body: "visible open-admin body" }),
      });
    });
    expect(stream).toContain(visibleId);
    expect(stream).not.toContain(hiddenId);
    expect(stream.toLowerCase()).not.toContain(HIDDEN_TITLE);
  });

  it("refuses self-scope escalation, including with a bad Origin", async () => {
    const escalate = await keyJson(instance, writeToken, `/api/keys/${writeKeyId}`, {
      method: "PATCH",
      body: JSON.stringify({ access: "write", projectIds: [], labelNames: [] }),
    });
    expect(escalate.res.status).toBe(403);
    expect(escalate.body).toMatchObject({ code: "admin_required" });

    const forged = await instance.app.request(`http://127.0.0.1:3000/api/keys/${writeKeyId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${writeToken}`,
        origin: "https://evil.example",
      },
      body: JSON.stringify({ access: "write", projectIds: [], labelNames: [] }),
    });
    expect(forged.status).toBe(403);
    const forgedBody = await forged.json() as { code?: string };
    expect(["admin_required", "origin_not_allowed"]).toContain(forgedBody.code);

    const listed = await mode.admin(instance, "/api/keys");
    const key = ((listed.body.keys as { id: string; projectIds: string[] }[]) ?? [])
      .find((item) => item.id === writeKeyId);
    expect(key?.projectIds?.length).toBeGreaterThan(0);

    const hidden = await keyJson(instance, writeToken, `/api/board/${hiddenId}`);
    expect(hidden.res.status).toBe(404);
  });

  it("returns 401 for an invalid or revoked omcp key and never anonymous admin", async () => {
    for (const token of ["omcp_not_a_real_key", revokedToken]) {
      const keys = await keyJson(instance, token, "/api/keys");
      expect(keys.res.status, token).toBe(401);
      expect(keys.body).not.toHaveProperty("keys");
      expect(leaksHidden(keys.body, hiddenId)).toBe(false);

      const exported = await keyJson(instance, token, "/api/board/export");
      expect(exported.res.status, token).toBe(401);
      expect(leaksHidden(exported.body, hiddenId)).toBe(false);

      const board = await keyJson(instance, token, "/api/board");
      expect(board.res.status, token).toBe(401);
      expect(leaksHidden(board.body, hiddenId)).toBe(false);

      const patch = await keyJson(instance, token, `/api/keys/${writeKeyId}`, {
        method: "PATCH",
        headers: { origin: TEST_ORIGIN },
        body: JSON.stringify({ projectIds: [], labelNames: [] }),
      });
      expect(patch.res.status, token).toBe(401);
    }
  });
});
