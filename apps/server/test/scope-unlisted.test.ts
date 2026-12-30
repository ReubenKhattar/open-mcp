import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, mcpScopeFor, restScopeFor } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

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

describe("deny-unlisted route and tool scopes", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      hookSecret: "unit-test-secret-encryption-key-2026",
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  it("fails if a REST route or MCP tool has no scope entry", () => {
    const source = readFileSync(resolve(process.cwd(), "apps/server/src/server/app.ts"), "utf8");
    const missingRoutes = collectRestRoutes(source).filter((route) => !restScopeFor(route.method, route.path));
    expect(missingRoutes).toEqual([]);

    const missingTools = instance.registry.listDescriptors()
      .map((tool) => tool.name)
      .filter((name) => !mcpScopeFor(name));
    expect(missingTools).toEqual([]);
  });

  it("denies an unlisted REST path for an authenticated key", async () => {
    const created = await instance.app.request("http://127.0.0.1:3000/api/keys", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ label: "scope-bot" }),
    });
    const body = await created.json() as { token: string };
    const denied = await instance.app.request("http://127.0.0.1:3000/api/not-a-real-route", {
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "admin_required" });
  });
});
