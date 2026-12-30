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
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, { ...rest, headers });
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
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, { ...rest, headers });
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
