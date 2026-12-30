import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import { insertWorkSpace, WORK_SPACE_ID } from "./spaces-fixture.js";

export { TEST_ADMIN_PASSWORD, adminHeaders, WORK_SPACE_ID };

export async function startScopeApp(): Promise<OpenMcpAppInstance> {
  const db = await createDbClient({ pgliteDataDir: "memory://" });
  return createOpenMcpApp({
    db,
    pgliteDataDir: "memory://",
    publicUrl: "http://127.0.0.1:3000",
    adminPassword: TEST_ADMIN_PASSWORD,
    hookSecret: "unit-test-secret-encryption-key-2026",
  });
}

export async function withVersionHeaders(
  instance: OpenMcpAppInstance,
  path: string,
  init: RequestInit,
  headers: Record<string, string>,
): Promise<RequestInit> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || headers["If-Match"] || headers["if-match"]) return init;
  const clean = path.split("?")[0] ?? path;
  const board = clean.match(/^\/api\/board\/([^/]+)/);
  if (board && !["bulk", "export", "import", "sweep-overdue"].includes(board[1])) {
    const note = await instance.notesStore.getNoteById(board[1]);
    if (note) headers["If-Match"] = `"${note.version}"`;
  }
  if (clean === "/api/board/bulk" && init.body) {
    const payload = JSON.parse(String(init.body)) as { ids?: string[]; expected_versions?: Record<string, number> };
    if (!payload.expected_versions && Array.isArray(payload.ids)) {
      const expected_versions: Record<string, number> = {};
      for (const id of payload.ids) {
        const note = await instance.notesStore.getNoteById(id);
        if (note) expected_versions[id] = note.version;
      }
      init = { ...init, body: JSON.stringify({ ...payload, expected_versions }) };
    }
  }
  const label = clean.match(/^\/api\/labels\/([^/]+)$/);
  if (label) {
    const labels = await instance.notesStore.listLabels();
    const found = labels.find((item) => item.name === decodeURIComponent(label[1]).toLowerCase());
    if (found) headers["If-Match"] = `"${found.version}"`;
  }
  const member = clean.match(/^\/api\/directory\/([^/]+)$/);
  if (member) {
    const found = await instance.notesStore.findMember(member[1]);
    if (found) headers["If-Match"] = `"${found.version}"`;
  }
  const group = clean.match(/^\/api\/groups\/([^/]+)/);
  if (group) {
    const groups = await instance.notesStore.listGroups();
    const found = groups.find((item) => item.id === group[1] || item.slug === group[1]);
    if (found) headers["If-Match"] = `"${found.version}"`;
  }
  const hook = clean.match(/^\/api\/hooks\/([^/]+)$/);
  if (hook) {
    const hooks = await instance.notesStore.listHooks();
    const found = hooks.find((item) => item.id === hook[1]);
    if (found) headers["If-Match"] = `"${found.version}"`;
  }
  const project = clean.match(/^\/api\/projects\/([^/]+)/);
  if (project) {
    const projects = await instance.notesStore.listProjects(true);
    const found = projects.find((item) => item.id === project[1] || item.slug === project[1]);
    if (found) headers["If-Match"] = `"${found.version}"`;
  }
  return init;
}

export async function adminJson(
  instance: OpenMcpAppInstance,
  path: string,
  init: RequestInit & { space?: string } = {},
) {
  const { space, ...rest } = init;
  const headers: Record<string, string> = {
    ...adminHeaders(),
    ...(rest.headers as Record<string, string> | undefined),
  };
  if (space) headers["X-Open-MCP-Space"] = space;
  const next = await withVersionHeaders(instance, path, rest, headers);
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, { ...next, headers });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { raw: text };
  }
  return { res, body, text };
}

export async function keyJson(
  instance: OpenMcpAppInstance,
  token: string,
  path: string,
  init: RequestInit & { space?: string } = {},
) {
  const { space, ...rest } = init;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
    ...(rest.headers as Record<string, string> | undefined),
  };
  if (space) headers["X-Open-MCP-Space"] = space;
  const next = await withVersionHeaders(instance, path, rest, headers);
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, { ...next, headers });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { raw: text };
  }
  return { res, body, text };
}

export async function mcpCall(
  instance: OpenMcpAppInstance,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await instance.app.request("http://127.0.0.1:3000/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result?: { content?: { text: string }[]; isError?: boolean };
    error?: { code: number; message: string; data?: { code?: string } };
  };
  return { res, body, text: body.result?.content?.[0]?.text ?? body.error?.message ?? "" };
}

export async function createKey(
  instance: OpenMcpAppInstance,
  input: Record<string, unknown>,
): Promise<{ token: string; id: string; key: Record<string, unknown> }> {
  const created = await adminJson(instance, "/api/keys", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (created.res.status !== 201) {
    throw new Error(`Failed to create key: ${created.res.status} ${created.text}`);
  }
  const key = created.body.key as { id: string };
  return { token: String(created.body.token), id: key.id, key: created.body.key as Record<string, unknown> };
}

export async function seedWorkSpace(instance: OpenMcpAppInstance): Promise<void> {
  await insertWorkSpace(instance.db);
}

export function noteIds(notes: unknown): string[] {
  if (!Array.isArray(notes)) return [];
  return notes.map((note) => String((note as { id?: string }).id ?? ""));
}

export function fillRoute(path: string, ids: Record<string, string> = {}): string {
  return path
    .replace(":id", ids.id ?? "missing-id")
    .replace(":name", ids.name ?? "missing-label")
    .replace(":memberId", ids.memberId ?? "missing-member");
}
