import { serve } from "@hono/node-server";
import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, browserHeaders } from "./admin-auth.js";

const UI_PASSWORD = "ui-password-12";
const ENV_PASSWORD = "env-password-12";
const ADMIN_TOKEN = "machine-admin-token";
const NEW_PASSWORD = "twelve-chars!";
const PROXY_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "tailscale-user-login",
  "tailscale-user-name",
  "tailscale-user-profile-pic",
  "tailscale-headers-info",
] as const;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ORIGIN_EXEMPT = new Set(["/oauth/token", "/oauth/register", "/mcp"]);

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
  throw new Error("No non-loopback IPv4 address is available for the local-request test.");
}

function cookieValue(header: string | null, name: string): string {
  const match = new RegExp(`${name}=([^;]+)`).exec(header ?? "");
  return match?.[1] ?? "";
}

function concretePath(path: string): string {
  return path
    .replace(/:id/g, "sample-id")
    .replace(/:memberId/g, "sample-member")
    .replace(/\*/g, "sample");
}

async function jsonRequest(
  instance: OpenMcpAppInstance,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
    method: init.method ?? "GET",
    headers: { "X-Open-MCP-Space": "spc_default", ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { res, body };
}

describe("adversarial admin CSRF, hosts, sessions, setup code, and recovery", () => {
  let secured: OpenMcpAppInstance;
  let open: OpenMcpAppInstance;

  beforeAll(async () => {
    secured = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      adminToken: ADMIN_TOKEN,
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
    warn.mockRestore();
  });

  afterAll(async () => {
    await secured.close();
    await open.close();
  });

  it("rejects a bad or missing Origin on every browser mutation, including open admin, login, logout, authorize, and consent", async () => {
    const cases: Array<{ name: string; instance: OpenMcpAppInstance }> = [
      { name: "password", instance: secured },
      { name: "open-admin", instance: open },
    ];
    for (const { name, instance } of cases) {
      const routes = instance.app.routes.filter((route) => MUTATING.has(route.method) && route.method !== "ALL");
      expect(routes.length, name).toBeGreaterThan(8);
      for (const route of routes) {
        const path = concretePath(route.path);
        if (ORIGIN_EXEMPT.has(route.path) || ORIGIN_EXEMPT.has(path)) continue;
        for (const origin of [undefined, "https://evil.example", "null"]) {
          const headers: Record<string, string> = { "content-type": "application/json" };
          if (origin) headers.origin = origin;
          const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
            method: route.method,
            headers,
            body: "{}",
          });
          expect(res.status, `${name} ${route.method} ${path} origin=${origin ?? "missing"}`).toBe(403);
          expect(await res.json(), `${name} ${route.method} ${path}`).toMatchObject({
            error: "Origin not allowed.",
            code: "origin_not_allowed",
          });
        }
      }
    }
  });

  it("rejects Sec-Fetch-Site cross-site on mutations even when Origin matches", async () => {
    const crossSite = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toMatchObject({ code: "cross_site_forbidden" });

    const sameOrigin = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://127.0.0.1:3000",
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(sameOrigin.status).toBe(200);

    const missing = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://127.0.0.1:3000",
      },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(missing.status).toBe(200);

    const read = await secured.app.request("http://127.0.0.1:3000/api/health", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(read.status).toBe(200);

    const tokenWrite = await secured.app.request("http://127.0.0.1:3000/api/directory", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ADMIN_TOKEN}`,
        "X-Open-MCP-Space": "spc_default",
      },
      body: JSON.stringify({ name: "Headerless Bot", handle: "headerless-bot", kind: "bot", role: "Agent" }),
    });
    expect(tokenWrite.status).toBe(201);

    const created = await secured.keyStore.createKey({ label: "fetch-site-mcp" });
    const mcp = await secured.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${created.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(200);
  });

  it("rejects Origin that does not match the request Host even when both hosts are allowlisted", async () => {
    const res = await secured.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("does not let a dummy Authorization header skip the Origin check on a cookie session", async () => {
    const login = await jsonRequest(secured, "/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: { password: TEST_ADMIN_PASSWORD },
    });
    expect(login.res.status).toBe(200);
    const cookie = cookieValue(login.res.headers.get("set-cookie"), "omcp_admin");
    const res = await secured.app.request("http://127.0.0.1:3000/api/directory", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `omcp_admin=${cookie}`,
        authorization: "Bearer not-a-real-admin-token",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ name: "csrf", handle: "csrf", kind: "bot" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("exempts POST /oauth/token and POST /oauth/register from the Origin check", async () => {
    const token = await secured.app.request("http://127.0.0.1:3000/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code" }),
    });
    expect(token.status).not.toBe(403);
    expect(await token.json()).not.toMatchObject({ code: "origin_not_allowed" });

    const register = await secured.app.request("http://127.0.0.1:3000/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1/callback"], client_name: "csrf-exempt" }),
    });
    expect(register.status).toBe(201);
  });

  it("does not apply the Origin check to requests authorized by ADMIN_TOKEN", async () => {
    const res = await secured.app.request("http://127.0.0.1:3000/api/directory", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({ name: "Token Bot", handle: "token-bot", kind: "bot", role: "Agent" }),
    });
    expect(res.status).not.toBe(403);
    expect(res.status).toBeLessThan(500);
  });

  it("rejects spoofed Host values with 400 host_not_allowed before auth", async () => {
    for (const host of ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example", ""]) {
      const res = await secured.app.request("http://127.0.0.1:3000/api/health", {
        headers: host ? { host } : { host: "evil.example" },
      });
      expect(res.status, host || "empty").toBe(400);
      expect(await res.json()).toMatchObject({ error: "Host not allowed.", code: "host_not_allowed" });
    }
  });

  it("accepts loopback, host.docker.internal, Public URL, and OPEN_MCP_ALLOWED_HOSTS", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "https://board.tailnet.example",
      allowedHosts: "lan.example",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      for (const host of ["127.0.0.1:3000", "localhost:3000", "host.docker.internal:3000", "board.tailnet.example", "lan.example"]) {
        const res = await app.app.request("http://127.0.0.1:3000/api/health", { headers: { host } });
        expect(res.status, host).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it("ignores a spoofed X-Forwarded-Host while trust proxy is off", async () => {
    const allowed = await secured.app.request("http://127.0.0.1:3000/api/health", {
      headers: { host: "127.0.0.1:3000", "x-forwarded-host": "evil.example" },
    });
    expect(allowed.status).toBe(200);

    const spoofed = await secured.app.request("http://127.0.0.1:3000/api/health", {
      headers: { host: "evil.example", "x-forwarded-host": "127.0.0.1" },
    });
    expect(spoofed.status).toBe(400);
    expect(await spoofed.json()).toMatchObject({ code: "host_not_allowed" });
  });

  it("rejects a forwarded host that is not on the allowlist when trust proxy is on", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
    });
    const bound = await listen(app, "127.0.0.1");
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port: bound.port,
          path: "/api/health",
          headers: { host: "127.0.0.1:3000", "x-forwarded-host": "evil.example" },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(400);
    } finally {
      await bound.close();
      await app.close();
    }
  });

  it("never treats a proxied loopback request as local for any Forwarded, X-Forwarded-*, or Tailscale header", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    const bound = await listen(locked);
    try {
      const local = await fetch(`http://127.0.0.1:${bound.port}/api/config`);
      expect(await local.json()).toMatchObject({ localRequest: true, canSetPassword: true });

      for (const name of PROXY_HEADERS) {
        const config = await fetch(`http://127.0.0.1:${bound.port}/api/config`, {
          headers: { [name]: name.startsWith("tailscale") ? "phone-user" : "203.0.113.9" },
        });
        expect(await config.json(), name).toMatchObject({
          localRequest: false,
          setupCodeRequired: true,
          canSetPassword: false,
        });
        const setPassword = await fetch(`http://127.0.0.1:${bound.port}/api/auth/password`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: `http://127.0.0.1:${bound.port}`,
            [name]: name.startsWith("tailscale") ? "phone-user" : "https",
          },
          body: JSON.stringify({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }),
        });
        expect(setPassword.status, name).toBe(403);
      }
    } finally {
      await bound.close();
      await locked.close();
    }
  });

  it("never treats a non-loopback socket as local even when Host is loopback", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    const bound = await listen(locked, "0.0.0.0");
    try {
      const config = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const req = httpRequest({
          hostname: nonLoopbackIPv4(),
          port: bound.port,
          path: "/api/config",
          method: "GET",
          headers: { host: "127.0.0.1" },
        }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk as Buffer));
          res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>));
        });
        req.on("error", reject);
        req.end();
      });
      expect(config).toMatchObject({ localRequest: false, setupCodeRequired: true, canSetPassword: false });

      const setPassword = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: nonLoopbackIPv4(),
          port: bound.port,
          path: "/api/auth/password",
          method: "POST",
          headers: {
            host: "127.0.0.1",
            origin: "http://127.0.0.1",
            "content-type": "application/json",
          },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }));
      });
      expect(setPassword).toBe(403);
    } finally {
      await bound.close();
      await locked.close();
    }
  });

  it("sets cookie Secure on a Serve-style HTTPS proxy and leaves HttpOnly SameSite=Lax Path=/", async () => {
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
            forwarded: "for=203.0.113.9;proto=https;host=board.tailnet.example",
            "x-forwarded-for": "203.0.113.9",
            "x-forwarded-proto": "https",
            "x-forwarded-host": "board.tailnet.example",
            "tailscale-user-login": "phone@example",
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
      expect(login.cookie).toMatch(/omcp_admin=/);
      expect(login.cookie).toMatch(/Secure/i);
      expect(login.cookie).toMatch(/HttpOnly/i);
      expect(login.cookie).toMatch(/SameSite=Lax/i);
      expect(login.cookie).toMatch(/Path=\//i);

      const localLogin = await fetch(`http://127.0.0.1:${bound.port}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `http://127.0.0.1:${bound.port}`,
        },
        body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
      });
      expect(localLogin.status).toBe(200);
      expect(localLogin.headers.get("set-cookie") ?? "").not.toMatch(/Secure/i);
    } finally {
      await bound.close();
      await serveApp.close();
    }
  });

  it("rate-limits setup-code brute force and rejects a correct code during lockout", async () => {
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
      const created = await locked.adminStore.createSetupCode();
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
        body: JSON.stringify({ code: created.code }),
      });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBeTruthy();
      expect(await limited.json()).toMatchObject({ code: "rate_limited" });
    } finally {
      await locked.close();
    }
  });

  it("consumes a setup code once and rejects a second password save with the same grant", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    try {
      const created = await locked.adminStore.createSetupCode();
      const first = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ code: created.code }),
      });
      expect(first.status).toBe(200);
      const grant = cookieValue(first.headers.get("set-cookie"), "omcp_setup");
      expect(grant).toBeTruthy();

      const second = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ code: created.code }),
      });
      expect(second.status).toBe(401);

      const saved = await locked.app.request("http://127.0.0.1:3000/api/auth/password", {
        method: "POST",
        headers: browserHeaders({ cookie: `omcp_setup=${grant}` }),
        body: JSON.stringify({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }),
      });
      expect(saved.status).toBe(200);

      const reuse = await locked.app.request("http://127.0.0.1:3000/api/auth/password", {
        method: "POST",
        headers: browserHeaders({ cookie: `omcp_setup=${grant}` }),
        body: JSON.stringify({ password: "another-pass!", confirm: "another-pass!" }),
      });
      expect(reuse.status).toBeGreaterThanOrEqual(400);
    } finally {
      await locked.close();
    }
  });

  it("lets only one concurrent setup-code submit succeed", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    try {
      const created = await locked.adminStore.createSetupCode();
      const statuses = await Promise.all([1, 2, 3].map(async () => {
        const res = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
          method: "POST",
          headers: browserHeaders(),
          body: JSON.stringify({ code: created.code }),
        });
        await res.arrayBuffer();
        return res.status;
      }));
      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    } finally {
      await locked.close();
    }
  });

  it("lists devices, signs out one device, and signs out all devices", async () => {
    const first = await jsonRequest(secured, "/api/auth/login", {
      method: "POST",
      headers: browserHeaders({ "user-agent": "PhoneA" }),
      body: { password: TEST_ADMIN_PASSWORD },
    });
    const second = await jsonRequest(secured, "/api/auth/login", {
      method: "POST",
      headers: browserHeaders({ "user-agent": "PhoneB" }),
      body: { password: TEST_ADMIN_PASSWORD },
    });
    expect(first.res.status).toBe(200);
    expect(second.res.status).toBe(200);
    const cookieA = `omcp_admin=${cookieValue(first.res.headers.get("set-cookie"), "omcp_admin")}`;
    const cookieB = `omcp_admin=${cookieValue(second.res.headers.get("set-cookie"), "omcp_admin")}`;

    const listed = await jsonRequest(secured, "/api/sessions", { headers: { cookie: cookieA } });
    expect(listed.res.status).toBe(200);
    const sessions = (listed.body as { sessions: Array<{ id: string; userAgent: string; current: boolean }> }).sessions;
    expect(sessions.some((row) => row.userAgent === "PhoneA" && row.current)).toBe(true);
    expect(sessions.some((row) => row.userAgent === "PhoneB")).toBe(true);
    const other = sessions.find((row) => row.userAgent === "PhoneB");
    expect(other?.id).toBeTruthy();

    const revoked = await secured.app.request(`http://127.0.0.1:3000/api/sessions/${other!.id}`, {
      method: "DELETE",
      headers: browserHeaders({ cookie: cookieA }),
    });
    expect(revoked.status).toBe(200);
    const afterOne = await secured.app.request("http://127.0.0.1:3000/api/directory", { headers: { cookie: cookieB, "X-Open-MCP-Space": "spc_default" } });
    expect(afterOne.status).toBe(401);
    const stillA = await secured.app.request("http://127.0.0.1:3000/api/directory", { headers: { cookie: cookieA, "X-Open-MCP-Space": "spc_default" } });
    expect(stillA.status).toBe(200);

    const logoutAll = await secured.app.request("http://127.0.0.1:3000/api/sessions", {
      method: "DELETE",
      headers: browserHeaders({ cookie: cookieA }),
    });
    expect(logoutAll.status).toBe(200);
    const afterAll = await secured.app.request("http://127.0.0.1:3000/api/directory", { headers: { cookie: cookieA, "X-Open-MCP-Space": "spc_default" } });
    expect(afterAll.status).toBe(401);
  });

  it("rejects an expired session even if the browser still sends the cookie", async () => {
    const login = await jsonRequest(secured, "/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: { password: TEST_ADMIN_PASSWORD },
    });
    const cookie = `omcp_admin=${cookieValue(login.res.headers.get("set-cookie"), "omcp_admin")}`;
    await secured.db.query("update admin_sessions set expires_at = now() - interval '1 minute'");
    const listed = await secured.app.request("http://127.0.0.1:3000/api/directory", { headers: { cookie, "X-Open-MCP-Space": "spc_default" } });
    expect(listed.status).toBe(401);
  });

  it("drops other open-admin browsers after the password is saved and keeps the current browser signed in", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    warn.mockRestore();
    try {
      const before = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { "X-Open-MCP-Space": "spc_default" },
      });
      expect(before.status).toBe(200);
      const saved = await app.app.request("http://127.0.0.1:3000/api/auth/password", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }),
      });
      expect(saved.status).toBe(200);
      const cookie = `omcp_admin=${cookieValue(saved.headers.get("set-cookie"), "omcp_admin")}`;
      const current = await app.app.request("http://127.0.0.1:3000/api/config", { headers: { cookie } });
      expect(await current.json()).toMatchObject({
        insecureOpenAdmin: false,
        authenticated: true,
        hasUiPassword: true,
        openAdminDisabled: true,
      });
      const other = await app.app.request("http://127.0.0.1:3000/api/directory");
      expect(other.status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("never re-enables open admin after recovery even when OPEN_MCP_INSECURE_OPEN_ADMIN is set", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-recover-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    warn.mockRestore();
    const saved = await first.app.request("http://127.0.0.1:3000/api/auth/password", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }),
    });
    expect(saved.status).toBe(200);
    await first.adminStore.recover();
    await first.close();

    const warnAgain = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const recovered = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    warnAgain.mockRestore();
    try {
      const config = await recovered.app.request("http://127.0.0.1:3000/api/config");
      expect(await config.json()).toMatchObject({
        insecureOpenAdmin: false,
        openAdminDisabled: true,
        adminLocked: true,
        authenticated: false,
        hasUiPassword: false,
      });
      const listed = await recovered.app.request("http://127.0.0.1:3000/api/directory");
      expect(listed.status).toBe(403);
    } finally {
      await recovered.close();
    }
  });

  it("prefers the UI password hash over ADMIN_PASSWORD and never accepts ADMIN_TOKEN on the login form", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-precede-"));
    const seeded = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: ENV_PASSWORD,
      adminToken: ADMIN_TOKEN,
    });
    const envLogin = await seeded.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: ENV_PASSWORD }),
    });
    expect(envLogin.status).toBe(200);
    const envCookie = `omcp_admin=${cookieValue(envLogin.headers.get("set-cookie"), "omcp_admin")}`;
    const changed = await seeded.app.request("http://127.0.0.1:3000/api/auth/password", {
      method: "POST",
      headers: browserHeaders({ cookie: envCookie }),
      body: JSON.stringify({
        currentPassword: ENV_PASSWORD,
        password: UI_PASSWORD,
        confirm: UI_PASSWORD,
      }),
    });
    expect(changed.status).toBe(200);
    await seeded.close();

    const app = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: ENV_PASSWORD,
      adminToken: ADMIN_TOKEN,
    });
    try {
      const uiLogin = await app.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: UI_PASSWORD }),
      });
      expect(uiLogin.status).toBe(200);

      const envRejected = await app.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: ENV_PASSWORD }),
      });
      expect(envRejected.status).toBe(401);
      expect(await envRejected.json()).toMatchObject({ error: "Invalid credentials" });

      const tokenLogin = await app.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: ADMIN_TOKEN }),
      });
      expect(tokenLogin.status).toBe(401);

      const tokenRoute = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "X-Open-MCP-Space": "spc_default" },
      });
      expect(tokenRoute.status).toBe(200);

      const envBearer = await app.app.request("http://127.0.0.1:3000/api/directory", {
        headers: { authorization: `Bearer ${ENV_PASSWORD}` },
      });
      expect(envBearer.status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("uses ADMIN_PASSWORD for login after recovery when that variable is set", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-recover-env-"));
    const first = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: ENV_PASSWORD,
      adminToken: "",
    });
    const login = await first.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: ENV_PASSWORD }),
    });
    const cookie = `omcp_admin=${cookieValue(login.headers.get("set-cookie"), "omcp_admin")}`;
    const changed = await first.app.request("http://127.0.0.1:3000/api/auth/password", {
      method: "POST",
      headers: browserHeaders({ cookie }),
      body: JSON.stringify({
        currentPassword: ENV_PASSWORD,
        password: UI_PASSWORD,
        confirm: UI_PASSWORD,
      }),
    });
    expect(changed.status).toBe(200);
    await first.adminStore.recover();
    await first.close();

    const recovered = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: ENV_PASSWORD,
      adminToken: "",
      insecureOpenAdmin: true,
    });
    try {
      const uiRejected = await recovered.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: UI_PASSWORD }),
      });
      expect(uiRejected.status).toBe(401);
      const envLogin = await recovered.app.request("http://127.0.0.1:3000/api/auth/login", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ password: ENV_PASSWORD }),
      });
      expect(envLogin.status).toBe(200);
      const config = await recovered.app.request("http://127.0.0.1:3000/api/config");
      expect(await config.json()).toMatchObject({ insecureOpenAdmin: false, openAdminDisabled: true });
    } finally {
      await recovered.close();
    }
  });

  it("lets an upgrade with no registered host accept requests and log a warning, then enforces the allowlist after registration", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-upgrade-host-"));
    const seed = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    await seed.adminStore.setSetting("install_kind", "upgrade");
    await seed.close();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const upgraded = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      expect(warn.mock.calls.some((call) => String(call[0]).includes("Host allowlist checks are off"))).toBe(true);
      const accepted = await upgraded.app.request("http://evil.example/api/health", {
        headers: { host: "evil.example" },
      });
      expect(accepted.status).toBe(200);
      const config = await upgraded.app.request("http://127.0.0.1:3000/api/config");
      expect(await config.json()).toMatchObject({
        hostAllowlistPending: true,
        hostAllowlistWarning: expect.stringContaining("Host allowlist"),
      });

      await upgraded.adminStore.registerAllowedHost("board.tailnet.example", true);
      const blocked = await upgraded.app.request("http://evil.example/api/health", {
        headers: { host: "evil.example" },
      });
      expect(blocked.status).toBe(400);
      expect(await blocked.json()).toMatchObject({ error: "Host not allowed.", code: "host_not_allowed" });
    } finally {
      warn.mockRestore();
      await upgraded.close();
    }

    const fresh = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      const denied = await fresh.app.request("http://evil.example/api/health", {
        headers: { host: "evil.example" },
      });
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({ error: "Host not allowed.", code: "host_not_allowed" });
    } finally {
      await fresh.close();
    }
  });

  it("does not let rotating X-Forwarded-For reset the Serve login limit while trust proxy is off", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "https://board.tailnet.example",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: false,
      adminLoginMaxFailures: 2,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    const bound = await listen(app);
    try {
      const failedLogin = (forwardedFor: string) => new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port: bound.port,
          path: "/api/auth/login",
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "board.tailnet.example",
            origin: "https://board.tailnet.example",
            "x-forwarded-for": forwardedFor,
          },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: "wrong-password" }));
      });
      expect(await failedLogin("203.0.113.10")).toBe(401);
      expect(await failedLogin("203.0.113.11")).toBe(401);
      expect(await failedLogin("198.51.100.9")).toBe(429);
    } finally {
      await bound.close();
      await app.close();
    }
  });

  it("ignores forwarded client headers from a non-loopback peer even when trust proxy is on", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
      adminLoginMaxFailures: 2,
      adminLoginGlobalMaxFailures: 30,
      adminLoginWindowMs: 60_000,
    });
    const bound = await listen(app, "0.0.0.0");
    try {
      const failedLogin = (forwardedFor: string) => new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: nonLoopbackIPv4(),
          port: bound.port,
          path: "/api/auth/login",
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "127.0.0.1",
            origin: "http://127.0.0.1",
            "x-forwarded-for": forwardedFor,
            "tailscale-user-login": `${forwardedFor}@example`,
          },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: "wrong-password" }));
      });
      expect(await failedLogin("203.0.113.10")).toBe(401);
      expect(await failedLogin("203.0.113.11")).toBe(401);
      expect(await failedLogin("198.51.100.9")).toBe(429);
    } finally {
      await bound.close();
      await app.close();
    }
  });

  it("keys the login bucket on Tailscale-User-Login when trust proxy is on behind loopback", async () => {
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
      const failedLogin = (login: string) => new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port: bound.port,
          path: "/api/auth/login",
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "board.tailnet.example",
            origin: "https://board.tailnet.example",
            "tailscale-user-login": login,
          },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: "wrong-password" }));
      });
      expect(await failedLogin("phone-a@example")).toBe(401);
      expect(await failedLogin("phone-a@example")).toBe(401);
      expect(await failedLogin("phone-a@example")).toBe(429);
      expect(await failedLogin("phone-b@example")).toBe(401);
    } finally {
      await bound.close();
      await app.close();
    }
  });

  it("rejects Origin values whose scheme or port does not match the registered origin", async () => {
    const app = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "https://board.tailnet.example",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    try {
      const post = (origin: string) => app.app.request("https://board.tailnet.example/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          host: "board.tailnet.example",
          origin,
        },
        body: JSON.stringify({ password: "wrong-password" }),
      });
      expect((await post("https://board.tailnet.example")).status).toBe(401);
      expect((await post("https://board.tailnet.example:443")).status).toBe(401);
      expect((await post("https://board.tailnet.example:9999")).status).toBe(403);
      expect((await post("http://board.tailnet.example:8445")).status).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("ignores X-Forwarded-Host from a non-loopback peer and when trust proxy is off", async () => {
    const open = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: false,
    });
    const loopback = await listen(open, "127.0.0.1");
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: "127.0.0.1",
          port: loopback.port,
          path: "/api/health",
          headers: { host: "127.0.0.1", "x-forwarded-host": "evil.example" },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(200);
    } finally {
      await loopback.close();
      await open.close();
    }

    const trusted = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: TEST_ADMIN_PASSWORD,
      trustProxy: true,
    });
    const bound = await listen(trusted, "0.0.0.0");
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: nonLoopbackIPv4(),
          port: bound.port,
          path: "/api/health",
          headers: { host: "127.0.0.1", "x-forwarded-host": "evil.example" },
        }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(200);
    } finally {
      await bound.close();
      await trusted.close();
    }
  });

  it("does not consume a setup code after a weak password and consumes it after a successful save", async () => {
    const locked = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: false,
    });
    try {
      const created = await locked.adminStore.createSetupCode();
      const submitted = await locked.app.request("http://127.0.0.1:3000/api/auth/setup-code", {
        method: "POST",
        headers: browserHeaders(),
        body: JSON.stringify({ code: created.code }),
      });
      expect(submitted.status).toBe(200);
      const grant = cookieValue(submitted.headers.get("set-cookie"), "omcp_setup");
      const weak = await locked.app.request("http://127.0.0.1:3000/api/auth/password", {
        method: "POST",
        headers: browserHeaders({ cookie: `omcp_setup=${grant}` }),
        body: JSON.stringify({ password: "short", confirm: "short" }),
      });
      expect(weak.status).toBe(400);
      const unused = await locked.db.query<{ consumed_at: unknown }>("select consumed_at from admin_setup_codes");
      expect(unused.rows.every((row) => row.consumed_at == null)).toBe(true);

      const saved = await locked.app.request("http://127.0.0.1:3000/api/auth/password", {
        method: "POST",
        headers: browserHeaders({ cookie: `omcp_setup=${grant}` }),
        body: JSON.stringify({ password: NEW_PASSWORD, confirm: NEW_PASSWORD }),
      });
      expect(saved.status).toBe(200);
      const used = await locked.db.query<{ consumed_at: unknown }>("select consumed_at from admin_setup_codes");
      expect(used.rows.some((row) => row.consumed_at != null)).toBe(true);
    } finally {
      await locked.close();
    }
  });
});
