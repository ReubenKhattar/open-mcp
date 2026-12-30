import { serve } from "@hono/node-server";
import { request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, browserHeaders } from "./admin-auth.js";

async function listen(
  instance: OpenMcpAppInstance,
  hostname = "127.0.0.1",
): Promise<{ port: number; close: () => Promise<void> }> {
  return await new Promise((resolve, reject) => {
    const server = serve({ fetch: instance.app.fetch, port: 0, hostname }, (info) => {
      resolve({
        port: info.port,
        close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
    server.on("error", reject);
  });
}

function nonLoopbackIPv4(): string {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  throw new Error("No non-loopback IPv4 address is available for the proxy peer test.");
}

function loginStatus(port: number, hostname: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname,
      port,
      path: "/api/auth/login",
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: `http://${headers.host ?? "127.0.0.1:3000"}`,
        ...headers,
      },
    }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(JSON.stringify({ password: "wrong-password" }));
  });
}

async function failedLogin(instance: OpenMcpAppInstance, headers: Record<string, string> = {}) {
  return instance.app.request("http://127.0.0.1:3000/api/auth/login", {
    method: "POST",
    headers: browserHeaders(headers),
    body: JSON.stringify({ password: "wrong-password" }),
  });
}

describe("admin login rate limits", () => {
  let noTrust: OpenMcpAppInstance;
  let trust: OpenMcpAppInstance;
  let globalApp: OpenMcpAppInstance;

  beforeAll(async () => {
    noTrust = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: false,
      adminLoginMaxFailures: 3,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    trust = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
      adminLoginMaxFailures: 3,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    globalApp = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
      adminLoginMaxFailures: 10,
      adminLoginGlobalMaxFailures: 5,
      adminLoginWindowMs: 60_000,
    });
  });

  afterAll(async () => {
    await noTrust.close();
    await trust.close();
    await globalApp.close();
  });

  it("does not let rotating X-Forwarded-For reset the per-IP limit when trust proxy is off", async () => {
    for (let i = 0; i < 3; i += 1) {
      const res = await failedLogin(noTrust, { "x-forwarded-for": `203.0.113.${i}` });
      expect(res.status).toBe(401);
    }
    const limited = await failedLogin(noTrust, { "x-forwarded-for": "198.51.100.9" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("uses the rightmost X-Forwarded-For hop when trust proxy is on and the peer is loopback", async () => {
    const bound = await listen(trust);
    try {
      for (let i = 0; i < 3; i += 1) {
        expect(await loginStatus(bound.port, "127.0.0.1", {
          host: "127.0.0.1:3000",
          "x-forwarded-for": `spoof-${i}, 203.0.113.10`,
        })).toBe(401);
      }
      expect(await loginStatus(bound.port, "127.0.0.1", {
        host: "127.0.0.1:3000",
        "x-forwarded-for": "other-spoof, 203.0.113.10",
      })).toBe(429);
      expect(await loginStatus(bound.port, "127.0.0.1", {
        host: "127.0.0.1:3000",
        "x-forwarded-for": "203.0.113.11",
      })).toBe(401);
    } finally {
      await bound.close();
    }
  });

  it("ignores forwarded headers from a non-loopback peer even when trust proxy is on", async () => {
    const peerApp = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
      adminLoginMaxFailures: 2,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    const bound = await listen(peerApp, "0.0.0.0");
    const peer = nonLoopbackIPv4();
    try {
      expect(await loginStatus(bound.port, peer, {
        host: "127.0.0.1:3000",
        "x-forwarded-for": "203.0.113.10",
        "tailscale-user-login": "phone@example.com",
      })).toBe(401);
      expect(await loginStatus(bound.port, peer, {
        host: "127.0.0.1:3000",
        "x-forwarded-for": "203.0.113.11",
        "tailscale-user-login": "other@example.com",
      })).toBe(401);
      expect(await loginStatus(bound.port, peer, {
        host: "127.0.0.1:3000",
        "x-forwarded-for": "198.51.100.9",
        "tailscale-user-login": "third@example.com",
      })).toBe(429);
    } finally {
      await bound.close();
      await peerApp.close();
    }
  });

  it("trips the global failure cap across distinct client IPs", async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await failedLogin(globalApp, { "x-forwarded-for": `198.51.100.${i}` });
      expect(res.status).toBe(401);
    }
    const limited = await failedLogin(globalApp, { "x-forwarded-for": "198.51.100.99" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("limits OAuth authorize password failures and presented admin tokens", async () => {
    const oauthApp = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: false,
      adminLoginMaxFailures: 2,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    try {
      for (let i = 0; i < 2; i += 1) {
        const res = await oauthApp.app.request("http://127.0.0.1:3000/oauth/authorize", {
          method: "POST",
          headers: browserHeaders({ "x-forwarded-for": `192.0.2.${i}` }),
          body: JSON.stringify({ password: "wrong-password" }),
        });
        expect(res.status).toBe(401);
      }
      const limited = await oauthApp.app.request("http://127.0.0.1:3000/oauth/authorize", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: "wrong-password" }),
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBeTruthy();
    } finally {
      await oauthApp.close();
    }

    const tokenApp = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: false,
      adminLoginMaxFailures: 2,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    try {
      for (let i = 0; i < 2; i += 1) {
        const res = await tokenApp.app.request("http://127.0.0.1:3000/api/directory", {
          headers: { authorization: "Bearer wrong-admin-token", "x-forwarded-for": `192.0.2.${i}` },
        });
        expect(res.status).toBe(401);
      }
      const limited = await tokenApp.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { authorization: "Bearer wrong-admin-token" },
      });
      expect(limited.status).toBe(429);
    } finally {
      await tokenApp.close();
    }
  });

  it("keeps a valid session or admin token working after the global cap trips", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      adminToken: "",
      trustProxy: false,
      adminLoginMaxFailures: 10,
      adminLoginGlobalMaxFailures: 3,
      adminLoginWindowMs: 60_000,
    });
    try {
      const login = await app.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(login.status).toBe(200);
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      for (let i = 0; i < 3; i += 1) {
        expect((await failedLogin(app)).status).toBe(401);
      }

      const session = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { cookie, "X-Open-MCP-Space": "spc_default" },
      });
      expect(session.status).toBe(200);

      const token = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { authorization: `Bearer ${TEST_ADMIN_PASSWORD}`, "X-Open-MCP-Space": "spc_default" },
      });
      expect(token.status).toBe(200);

      const wrong = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { authorization: "Bearer wrong-admin-token" },
      });
      expect(wrong.status).toBe(429);
      expect(wrong.headers.get("retry-after")).toBeTruthy();

      const correctLogin = await app.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(correctLogin.status).toBe(429);

      const anonymous = await app.app.request("http://127.0.0.1:3000/api/directory");
      expect(anonymous.status).toBe(401);
    } finally {
      await app.close();
    }
  });
});
