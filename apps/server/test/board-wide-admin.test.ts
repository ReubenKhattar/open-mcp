import { afterEach, describe, expect, it } from "vitest";
import { isBoardWideApiPath } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, TEST_ORIGIN, adminHeaders, browserHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start() {
  const instance = await createOpenMcpApp({
    pgliteDataDir: "memory://",
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
    publicUrl: "http://127.0.0.1:3000",
  });
  instances.push(instance);
  return instance;
}

function withoutSpace(headers: Record<string, string>): Record<string, string> {
  const next = { ...headers };
  for (const key of Object.keys(next)) {
    if (key.toLowerCase() === "x-open-mcp-space") delete next[key];
  }
  return next;
}

describe("install-wide admin routes", () => {
  it("treats allowed hosts and Public URL as board-wide", () => {
    expect(isBoardWideApiPath("/api/allowed-hosts")).toBe(true);
    expect(isBoardWideApiPath("/api/public-url")).toBe(true);
    expect(isBoardWideApiPath("/api/settings")).toBe(true);
    expect(isBoardWideApiPath("/api/spaces")).toBe(true);
    expect(isBoardWideApiPath("/api/sessions")).toBe(true);
    expect(isBoardWideApiPath("/api/first-run")).toBe(true);
    expect(isBoardWideApiPath("/api/webhooks/revoke-grandfathered-lan-http")).toBe(true);
    expect(isBoardWideApiPath("/api/directory")).toBe(false);
    expect(isBoardWideApiPath("/api/board/reset")).toBe(false);
  });

  it("lets an admin read and write allowed hosts and Public URL with no Space header", async () => {
    const instance = await start();
    const listed = await instance.app.request("http://127.0.0.1:3000/api/allowed-hosts", {
      headers: withoutSpace(adminHeaders()),
    });
    expect(listed.status).toBe(200);

    const registered = await instance.app.request("http://127.0.0.1:3000/api/allowed-hosts", {
      method: "POST",
      headers: withoutSpace(adminHeaders({ origin: TEST_ORIGIN })),
      body: JSON.stringify({ host: "board.tailnet.ts.net", confirm: true }),
    });
    expect(registered.status).toBe(200);

    const saved = await instance.app.request("http://127.0.0.1:3000/api/public-url", {
      method: "PATCH",
      headers: withoutSpace(adminHeaders({ origin: TEST_ORIGIN })),
      body: JSON.stringify({ publicUrl: "https://board.tailnet.ts.net", confirmPublicUrl: true }),
    });
    expect(saved.status).toBe(200);
  });

  it("rejects non-admins on allowed hosts and Public URL", async () => {
    const instance = await start();
    expect((await instance.app.request("http://127.0.0.1:3000/api/allowed-hosts")).status).toBe(401);
    expect((await instance.app.request("http://127.0.0.1:3000/api/allowed-hosts", {
      method: "POST",
      headers: withoutSpace(browserHeaders()),
      body: JSON.stringify({ host: "board.tailnet.ts.net", confirm: true }),
    })).status).toBe(401);
    expect((await instance.app.request("http://127.0.0.1:3000/api/public-url", {
      method: "PATCH",
      headers: withoutSpace(browserHeaders()),
      body: JSON.stringify({ publicUrl: "https://board.tailnet.ts.net", confirmPublicUrl: true }),
    })).status).toBe(401);
  });

  it("keeps the remaining install-wide routes admin-only, CSRF-protected, and board-wide", async () => {
    const instance = await start();
    const reads = ["/api/settings", "/api/spaces", "/api/sessions", "/api/first-run", "/api/allowed-hosts"];
    for (const path of reads) {
      expect((await instance.app.request(`http://127.0.0.1:3000${path}`)).status, path).toBe(401);
      const listed = await instance.app.request(`http://127.0.0.1:3000${path}`, {
        headers: withoutSpace(adminHeaders()),
      });
      expect(listed.status, path).toBe(200);
    }

    const mutations: { path: string; method: string; body: unknown }[] = [
      { path: "/api/settings", method: "PATCH", body: { allowLanHttp: false } },
      { path: "/api/spaces", method: "POST", body: { name: "Audit Space", slug: "audit-space" } },
      { path: "/api/first-run", method: "PATCH", body: { status: "skipped" } },
      { path: "/api/webhooks/revoke-grandfathered-lan-http", method: "POST", body: {} },
      { path: "/api/allowed-hosts", method: "POST", body: { host: "phone.tailnet.ts.net", confirm: true } },
      { path: "/api/public-url", method: "PATCH", body: { publicUrl: "https://phone.tailnet.ts.net", confirmPublicUrl: true } },
    ];
    for (const call of mutations) {
      const anonymous = await instance.app.request(`http://127.0.0.1:3000${call.path}`, {
        method: call.method,
        headers: withoutSpace(browserHeaders()),
        body: JSON.stringify(call.body),
      });
      expect(anonymous.status, `${call.path} anonymous`).toBe(401);

      const noOrigin = await instance.app.request(`http://127.0.0.1:3000${call.path}`, {
        method: call.method,
        headers: withoutSpace({
          "content-type": "application/json",
          cookie: "omcp_admin=missing",
        }),
        body: JSON.stringify(call.body),
      });
      expect(noOrigin.status, `${call.path} missing origin`).toBe(403);

      const ok = await instance.app.request(`http://127.0.0.1:3000${call.path}`, {
        method: call.method,
        headers: withoutSpace(adminHeaders({ origin: TEST_ORIGIN })),
        body: JSON.stringify(call.body),
      });
      expect(ok.status, `${call.path} admin`).toBeLessThan(400);
      expect(await ok.clone().json().catch(() => ({}))).not.toMatchObject({ code: "space_required" });
    }
  });
});
