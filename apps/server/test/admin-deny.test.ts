import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, browserHeaders } from "./admin-auth.js";

const PUBLIC_API = new Set([
  "/api/health",
  "/api/config",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/setup-code",
  "/api/auth/password",
]);

function concretePath(path: string): string {
  return path
    .replace(/:id/g, "sample-id")
    .replace(/:memberId/g, "sample-member")
    .replace(/\*/g, "sample");
}

describe("admin deny-by-default", () => {
  let locked: OpenMcpAppInstance;
  let secured: OpenMcpAppInstance;
  let open: OpenMcpAppInstance;

  beforeAll(async () => {
    locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    secured = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      adminToken: "",
      insecureOpenAdmin: false,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    open = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    expect(warn.mock.calls.some((call) => String(call[0]).includes("OPEN_MCP_INSECURE_OPEN_ADMIN"))).toBe(true);
    warn.mockRestore();
  });

  afterAll(async () => {
    await locked.close();
    await secured.close();
    await open.close();
  });

  it("denies every registered admin route when no admin secret is configured", async () => {
    const routes = locked.app.routes.filter((route) => route.path.startsWith("/api/") && route.method !== "ALL");
    expect(routes.length).toBeGreaterThan(10);
    for (const route of routes) {
      if (PUBLIC_API.has(route.path)) continue;
      const res = await locked.app.request(`http://127.0.0.1:3000${concretePath(route.path)}`, {
        method: route.method,
        headers: browserHeaders(),
        body: route.method === "GET" || route.method === "HEAD" ? undefined : "{}",
      });
      expect(res.status, `${route.method} ${route.path}`).toBe(403);
    }

    const health = await locked.app.request("http://127.0.0.1:3000/api/health");
    expect(health.status).toBe(200);
    const config = await locked.app.request("http://127.0.0.1:3000/api/config");
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ adminLocked: true, authenticated: false });
  });

  it("accepts the admin password and rejects a wrong password", async () => {
    const denied = await secured.app.request("http://127.0.0.1:3000/api/directory");
    expect(denied.status).toBe(401);

    const bad = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: "wrong-password" }),
    });
    expect(bad.status).toBe(401);

    const login = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("omcp_admin=");

    const listed = await secured.app.request("http://127.0.0.1:3000/api/directory", {
      headers: { cookie: cookie.split(";")[0] ?? "", "X-Open-MCP-Space": "spc_default" },
    });
    expect(listed.status).toBe(200);

    const bearer = await secured.app.request("http://127.0.0.1:3000/api/keys", {
      headers: { authorization: `Bearer ${TEST_ADMIN_PASSWORD}`, "X-Open-MCP-Space": "spc_default" },
    });
    expect(bearer.status).toBe(200);
  });

  it("accepts ADMIN_TOKEN", async () => {
    const tokenApp = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminToken: "test-admin-token-not-a-secret",
      adminPassword: "",
      insecureOpenAdmin: false,
    });
    try {
      const denied = await tokenApp.app.request("http://127.0.0.1:3000/api/settings");
      expect(denied.status).toBe(401);
      const ok = await tokenApp.app.request("http://127.0.0.1:3000/api/settings", {
        headers: { "x-admin-token": "test-admin-token-not-a-secret" },
      });
      expect(ok.status).toBe(200);
    } finally {
      await tokenApp.close();
    }
  });

  it("opens admin routes only when OPEN_MCP_INSECURE_OPEN_ADMIN is set", async () => {
    const listed = await open.app.request("http://127.0.0.1:3000/api/directory", {
      headers: { "X-Open-MCP-Space": "spc_default" },
    });
    expect(listed.status).toBe(200);
    const config = await open.app.request("http://127.0.0.1:3000/api/config");
    expect(await config.json()).toMatchObject({ insecureOpenAdmin: true, authenticated: true, adminLocked: false });
  });

  it("keeps /mcp API-key auth when admin is locked", async () => {
    const created = await locked.keyStore.createKey({ label: "locked-admin-mcp" });
    const missing = await locked.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(missing.status).toBe(401);
    const ok = await locked.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${created.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(ok.status).toBe(200);
  });
});
