import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AdminStore } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start(dataDir?: string) {
  const instance = await createOpenMcpApp({
    pgliteDataDir: dataDir ?? mkdtempSync(join(tmpdir(), "omcp-public-url-")),
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("public URL scheme lockout", () => {
  it("returns 409 host_scheme_conflict when Public URL flips the current loopback host to https", async () => {
    const instance = await start();
    const res = await instance.app.request("http://localhost:3200/api/public-url", {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://localhost:3200", host: "localhost:3200" }),
      body: JSON.stringify({ publicUrl: "https://localhost:3200", confirmPublicUrl: true }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "host_scheme_conflict" });

    const write = await instance.app.request("http://localhost:3200/api/settings", {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://localhost:3200", host: "localhost:3200" }),
      body: JSON.stringify({ timezone: "UTC", timezoneConfirmed: true }),
    });
    expect(write.status).toBe(200);
  });

  it("accepts an http Public URL for host.docker.internal", async () => {
    const instance = await start();
    const res = await instance.app.request("http://127.0.0.1:3000/api/public-url", {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" }),
      body: JSON.stringify({ publicUrl: "http://host.docker.internal:3000", confirmPublicUrl: true }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ publicUrl: "http://host.docker.internal:3000" });
  });

  it("still refuses an http Public URL for a non-loopback public host", async () => {
    const instance = await start();
    const res = await instance.app.request("http://127.0.0.1:3000/api/public-url", {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" }),
      body: JSON.stringify({ publicUrl: "http://board.tailnet.ts.net", confirmPublicUrl: true }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "public_url_failed" });
  });

  it("refuses to register a different public host as http", async () => {
    const instance = await start();
    const res = await instance.app.request("http://127.0.0.1/api/allowed-hosts", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ host: "http://board.tailnet.ts.net", confirm: true }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "host_scheme_conflict" });
  });

  it("ignores a saved loopback https scheme when the request arrived over http", async () => {
    const instance = await start();
    const store = new AdminStore(instance.db);
    await store.setSetting("public_url", "https://localhost:3200");
    await store.registerAllowedHost("localhost", true);

    const login = await instance.app.request("http://localhost:3200/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3200", host: "localhost:3200" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toBeTruthy();

    const write = await instance.app.request("http://localhost:3200/api/settings", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3200",
        host: "localhost:3200",
        cookie,
      },
      body: JSON.stringify({ timezone: "UTC", timezoneConfirmed: true }),
    });
    expect(write.status).toBe(200);
  });

  it("clears the saved Public URL on restart recovery so http writes work again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-public-url-reset-"));
    const first = await start(dir);
    const store = new AdminStore(first.db);
    await store.setSetting("public_url", "https://localhost:3200");
    await store.registerAllowedHost("localhost", true);
    await first.close();
    instances.pop();

    process.env.OPEN_MCP_RESET_ALLOWED_HOSTS = "1";
    try {
      const recovered = await start(dir);
      const listed = await recovered.app.request("http://localhost:3200/api/allowed-hosts", {
        headers: adminHeaders({ host: "localhost:3200" }),
      });
      expect(await listed.json()).toMatchObject({ publicUrl: "" });

      const write = await recovered.app.request("http://localhost:3200/api/settings", {
        method: "PATCH",
        headers: adminHeaders({ origin: "http://localhost:3200", host: "localhost:3200" }),
        body: JSON.stringify({ timezone: "UTC", timezoneConfirmed: true }),
      });
      expect(write.status).toBe(200);
    } finally {
      delete process.env.OPEN_MCP_RESET_ALLOWED_HOSTS;
    }
  });
});
