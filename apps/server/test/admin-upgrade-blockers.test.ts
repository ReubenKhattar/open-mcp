import { serve } from "@hono/node-server";
import { request as httpRequest } from "node:http";
import { describe, expect, it } from "vitest";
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

describe("upgrade host grace, Serve cookies, rate limits, and audit", () => {
  it("does not enforce Host checks on upgrade until a public host is registered", async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    const upgraded = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      await upgraded.adminStore.setSetting("install_kind", "upgrade");
      const openHost = await upgraded.app.request("http://board.tailnet.example/api/health", {
        headers: { host: "board.tailnet.example" },
      });
      expect(openHost.status).toBe(200);
      const config = await upgraded.app.request("http://127.0.0.1:3000/api/config");
      expect(await config.json()).toMatchObject({ hostAllowlistPending: true });

      await upgraded.adminStore.registerAllowedHost("board.tailnet.example", true);
      const allowed = await upgraded.app.request("http://board.tailnet.example/api/health", {
        headers: { host: "board.tailnet.example" },
      });
      expect(allowed.status).toBe(200);
      const blocked = await upgraded.app.request("http://evil.example/api/health", {
        headers: { host: "evil.example" },
      });
      expect(blocked.status).toBe(400);
      expect(await blocked.json()).toMatchObject({ code: "host_not_allowed" });
    } finally {
      await upgraded.close();
    }
  });

  it("during the pending upgrade exception, requires https Origin on a non-loopback Host", async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    const upgraded = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      await upgraded.adminStore.setSetting("install_kind", "upgrade");
      const httpOrigin = await upgraded.app.request("http://board.tailnet.example/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "board.tailnet.example",
          origin: "http://board.tailnet.example",
        },
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(httpOrigin.status).toBe(403);
      expect(await httpOrigin.json()).toMatchObject({ code: "origin_not_allowed" });

      const httpsOrigin = await upgraded.app.request("http://board.tailnet.example/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "board.tailnet.example",
          origin: "https://board.tailnet.example",
        },
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(httpsOrigin.status).toBe(200);

      const loopback = await upgraded.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
        },
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(loopback.status).toBe(200);
    } finally {
      await upgraded.close();
    }
  });

  it("still rejects an unregistered Host on a fresh install", async () => {
    const fresh = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      const res = await fresh.app.request("http://board.tailnet.example/api/health", {
        headers: { host: "board.tailnet.example" },
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "host_not_allowed" });
    } finally {
      await fresh.close();
    }
  });

  it("sets Secure on a Serve login when OPEN_MCP_ALLOWED_HOSTS lists a bare tailnet host", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      allowedHosts: "board.tailnet.example",
    });
    try {
      const login = await app.app.request("http://board.tailnet.example/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "board.tailnet.example",
          origin: "https://board.tailnet.example",
        },
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(login.status).toBe(200);
      expect(login.headers.get("set-cookie") ?? "").toMatch(/Secure/i);
    } finally {
      await app.close();
    }
  });

  it("rejects a valid cookie plus an invalid machine header with 401", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      const login = await app.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const res = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: {
          cookie,
          authorization: "Bearer not-a-real-admin-token",
        },
      });
      expect(res.status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("audits failed logins and open-admin mutations", async () => {
    const secured = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    const open = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    try {
      const failed = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: "wrong-password" }),
      });
      expect(failed.status).toBe(401);
      const failures = await secured.db.query<{ action: string; summary: string }>(
        "select action, summary from admin_audit_log where action = 'login_failure'",
      );
      expect(failures.rows.length).toBeGreaterThan(0);
      expect(failures.rows[0]?.summary).not.toMatch(/wrong-password/);

      const created = await open.app.request("http://127.0.0.1:3000/api/directory", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ name: "Open Bot", handle: "open-bot", kind: "bot" }),
      });
      expect(created.status).toBe(201);
      const mutations = await open.db.query<{ action: string }>(
        "select action from admin_audit_log where action = 'open_admin_mutation'",
      );
      expect(mutations.rows.length).toBeGreaterThan(0);
    } finally {
      await secured.close();
      await open.close();
    }
  });

  it("keys Serve login failures by forwarded client and keeps setup-code failures in a separate bucket", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "https://board.tailnet.example",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
      adminLoginMaxFailures: 2,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    const bound = await listen(app);
    try {
      const login = (ip: string, tailscaleLogin?: string) => new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port: bound.port,
          path: "/api/auth/login",
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "board.tailnet.example",
            origin: "https://board.tailnet.example",
            "x-forwarded-for": ip,
            ...(tailscaleLogin ? { "tailscale-user-login": tailscaleLogin } : {}),
          },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: "wrong-password" }));
      });
      expect(await login("203.0.113.10")).toBe(401);
      expect(await login("203.0.113.10")).toBe(401);
      expect(await login("203.0.113.10")).toBe(429);
      expect(await login("203.0.113.11")).toBe(401);
      expect(await login("198.51.100.1", "phone@example.com")).toBe(401);
      expect(await login("198.51.100.2", "phone@example.com")).toBe(401);
      expect(await login("198.51.100.3", "phone@example.com")).toBe(429);

      const locked = await createOpenMcpApp({
        db: await createDbClient({ pgliteDataDir: "memory://" }),
        pgliteDataDir: "memory://",
        publicUrl: "http://127.0.0.1:3000",
        adminPassword: "",
        adminToken: "",
        adminLoginMaxFailures: 2,
        adminLoginGlobalMaxFailures: 30,
      });
      try {
        for (let i = 0; i < 2; i += 1) {
          const res = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
            method: "POST",
            headers: browserHeaders(),
            body: JSON.stringify({ code: "nope" }),
          });
          expect(res.status).toBe(401);
        }
        const setupLimited = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
          method: "POST",
          headers: browserHeaders(),
          body: JSON.stringify({ code: "nope" }),
        });
        expect(setupLimited.status).toBe(429);
        await locked.adminStore.saveFirstPassword({ password: "twelve-chars!" });
        const loginAfterSetupLimit = await locked.app.request("http://127.0.0.1:3000/api/auth/login", {
          method: "POST",
          headers: browserHeaders(),
          body: JSON.stringify({ password: "wrong-password" }),
        });
        expect(loginAfterSetupLimit.status).toBe(401);
      } finally {
        await locked.close();
      }
    } finally {
      await bound.close();
      await app.close();
    }
  });
});
