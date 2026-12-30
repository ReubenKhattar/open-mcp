import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ORIGIN } from "./admin-auth.js";

describe("open admin rejects credential-like material", () => {
  let open: OpenMcpAppInstance;
  let keyId = "";
  let token = "";

  beforeAll(async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    open = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: TEST_ORIGIN,
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    warn.mockRestore();
    const created = await open.keyStore.createKey({ label: "open-admin-probe" });
    keyId = created.key.id;
    token = created.token;
  });

  afterAll(async () => {
    await open.close();
  });

  function presentations(): Array<{ name: string; url: string; headers: Record<string, string> }> {
    return [
      { name: "query token", url: `/api/directory?token=${token}`, headers: {} },
      { name: "query access_token", url: `/api/directory?access_token=${token}`, headers: {} },
      { name: "query api_key", url: `/api/directory?api_key=${token}`, headers: {} },
      { name: "query key", url: `/api/directory?key=${token}`, headers: {} },
      { name: "bare Authorization key", url: "/api/directory", headers: { authorization: token } },
      { name: "Token scheme", url: "/api/directory", headers: { authorization: `Token ${token}` } },
      { name: "Basic scheme", url: "/api/directory", headers: { authorization: `Basic ${token}` } },
      { name: "non-session cookie", url: "/api/directory", headers: { cookie: `api_key=${token}` } },
    ];
  }

  it("returns 401 for each unsupported credential form on an admin route and on key PATCH", async () => {
    for (const presentation of presentations()) {
      const admin = await open.app.request(`http://127.0.0.1:3000${presentation.url}`, {
        headers: { "X-Open-MCP-Space": "spc_default", ...presentation.headers },
      });
      expect(admin.status, presentation.name).toBe(401);

      const patchUrl = presentation.url.replace("/api/directory", `/api/keys/${keyId}`);
      const patched = await open.app.request(`http://127.0.0.1:3000${patchUrl}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: TEST_ORIGIN,
          "X-Open-MCP-Space": "spc_default",
          ...presentation.headers,
        },
        body: JSON.stringify({ note: "should-not-apply" }),
      });
      expect(patched.status, `${presentation.name} PATCH`).toBe(401);
    }

    const listed = await open.app.request("http://127.0.0.1:3000/api/keys", {
      headers: { "X-Open-MCP-Space": "spc_default" },
    });
    expect(listed.status).toBe(200);
    const body = await listed.json() as { keys: Array<{ id: string; note?: string }> };
    expect(body.keys.find((key) => key.id === keyId)?.note ?? "").not.toBe("should-not-apply");
  });

  it("keeps a well-formed Bearer omcp key off open admin", async () => {
    const listed = await open.app.request("http://127.0.0.1:3000/api/keys", {
      headers: {
        authorization: `Bearer ${token}`,
        "X-Open-MCP-Space": "spc_default",
      },
    });
    expect(listed.status).not.toBe(200);
    expect(await listed.json()).not.toHaveProperty("keys");

    const board = await open.app.request("http://127.0.0.1:3000/api/board", {
      headers: {
        authorization: `Bearer ${token}`,
        "X-Open-MCP-Space": "spc_default",
      },
    });
    // A well-formed Bearer key may read records in its Space. It must not become open admin.
    expect(board.status).toBe(200);

    const patched = await open.app.request(`http://127.0.0.1:3000/api/keys/${keyId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: TEST_ORIGIN,
        authorization: `Bearer ${token}`,
        "X-Open-MCP-Space": "spc_default",
      },
      body: JSON.stringify({ note: "bearer-should-not-admin" }),
    });
    expect(patched.status).not.toBe(200);
  });

  it("accepts X-API-Key on REST with the same scope rules as Bearer", async () => {
    const board = await open.app.request("http://127.0.0.1:3000/api/board", {
      headers: {
        "x-api-key": token,
        "X-Open-MCP-Space": "spc_default",
      },
    });
    expect(board.status).toBe(200);

    const listed = await open.app.request("http://127.0.0.1:3000/api/keys", {
      headers: {
        "x-api-key": token,
        "X-Open-MCP-Space": "spc_default",
      },
    });
    expect(listed.status).toBe(403);
    expect(await listed.json()).toMatchObject({ code: "admin_required" });

    const patched = await open.app.request(`http://127.0.0.1:3000/api/keys/${keyId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: TEST_ORIGIN,
        "x-api-key": token,
        "X-Open-MCP-Space": "spc_default",
      },
      body: JSON.stringify({ note: "api-key-should-not-admin" }),
    });
    expect(patched.status).toBe(403);
  });

  it("still opens admin when the request carries no credential-like material", async () => {
    const listed = await open.app.request("http://127.0.0.1:3000/api/directory", {
      headers: { "X-Open-MCP-Space": "spc_default" },
    });
    expect(listed.status).toBe(200);
    const config = await open.app.request("http://127.0.0.1:3000/api/config");
    expect(await config.json()).toMatchObject({ insecureOpenAdmin: true, authenticated: true });
  });
});
