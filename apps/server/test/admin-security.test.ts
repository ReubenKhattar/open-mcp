import { serve } from "@hono/node-server";
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, browserHeaders } from "./admin-auth.js";

async function listen(instance: OpenMcpAppInstance): Promise<{ port: number; close: () => Promise<void> }> {
  return await new Promise((resolve, reject) => {
    const server = serve({ fetch: instance.app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
      resolve({
        port: info.port,
        close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
    server.on("error", reject);
  });
}

describe("admin host, origin, local request, sessions, and setup code", () => {
  let secured: OpenMcpAppInstance;
  let open: OpenMcpAppInstance;

  beforeAll(async () => {
    secured = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      adminSessionTtlMs: 60_000,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    open = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    warn.mockRestore();
  });

  afterAll(async () => {
    await secured.close();
    await open.close();
  });

  it("rejects a spoofed Host with 400 host_not_allowed", async () => {
    const res = await secured.app.request("http://127.0.0.1:3000/api/health", {
      headers: { host: "evil.example" },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Host not allowed.", code: "host_not_allowed" });
  });

  it("rejects a browser mutation with a bad Origin as 403 origin_not_allowed", async () => {
    const res = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "Origin not allowed.", code: "origin_not_allowed" });
  });

  it("rejects a browser mutation with a missing Origin", async () => {
    const res = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("does not treat a proxied loopback request as local", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    const bound = await listen(locked);
    try {
      const config = await fetch(`http://127.0.0.1:${bound.port}/api/config`, {
        headers: { "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https" },
      });
      expect(await config.json()).toMatchObject({ localRequest: false, setupCodeRequired: true, canSetPassword: false });
      const setPassword = await fetch(`http://127.0.0.1:${bound.port}/api/auth/password`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `http://127.0.0.1:${bound.port}`,
          "x-forwarded-for": "203.0.113.9",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({ password: "twelve-chars!", confirm: "twelve-chars!" }),
      });
      expect(setPassword.status).toBe(403);
    } finally {
      await bound.close();
      await locked.close();
    }
  });

  it("sets the Secure cookie flag for a Serve-style HTTPS host", async () => {
    const serveApp = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      publicUrl: "https://board.tailnet.example",
    });
    const bound = await listen(serveApp);
    try {
      const login = await new Promise<{ status: number; cookie: string }>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port: bound.port,
          path: "/api/auth/login",
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "board.tailnet.example",
            origin: "https://board.tailnet.example",
          },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve({
            status: res.statusCode ?? 0,
            cookie: String(res.headers["set-cookie"] ?? ""),
          }));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: TEST_ADMIN_PASSWORD }));
      });
      expect(login.status).toBe(200);
      expect(login.cookie).toMatch(/Secure/i);
    } finally {
      await bound.close();
      await serveApp.close();
    }
  });

  it("rate-limits setup-code brute force", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
      adminLoginMaxFailures: 3,
      adminLoginGlobalMaxFailures: 30,
    });
    try {
      for (let i = 0; i < 3; i += 1) {
        const res = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
          method: "POST",
          headers: browserHeaders(),
          body: JSON.stringify({ code: `wrong-${i}` }),
        });
        expect(res.status).toBe(401);
      }
      const limited = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ code: "wrong-again" }),
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBeTruthy();
    } finally {
      await locked.close();
    }
  });

  it("rejects an expired session even if the cookie is still sent", async () => {
    const login = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await secured.db.query("update admin_sessions set expires_at = now() - interval '1 minute'");
    const listed = await secured.app.request("http://127.0.0.1:3000/api/directory", {
      headers: { cookie },
    });
    expect(listed.status).toBe(401);
  });

  it("migrates open admin to a password and keeps the current browser signed in", async () => {
    const setPassword = await open.app.request("http://127.0.0.1:3000/api/auth/password", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: "twelve-chars!", confirm: "twelve-chars!" }),
    });
    expect(setPassword.status).toBe(200);
    const cookie = (setPassword.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toContain("omcp_admin=");
    const config = await open.app.request("http://127.0.0.1:3000/api/config", {
      headers: { cookie },
    });
    expect(await config.json()).toMatchObject({
      insecureOpenAdmin: false,
      authenticated: true,
      hasUiPassword: true,
      openAdminDisabled: true,
    });
    const other = await open.app.request("http://127.0.0.1:3000/api/directory");
    expect(other.status).toBe(401);
  });
});
