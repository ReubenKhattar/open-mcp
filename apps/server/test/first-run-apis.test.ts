import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, TEST_ORIGIN, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];
const servers: Array<{ close: () => void }> = [];

afterEach(async () => {
  while (servers.length) servers.pop()?.close();
  while (instances.length) await instances.pop()?.close();
});

async function start() {
  const dataDir = mkdtempSync(join(tmpdir(), "omcp-first-run-apis-"));
  const instance = await createOpenMcpApp({
    pgliteDataDir: dataDir,
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("first-run supporting APIs", () => {
  it("saves an IANA timezone from PATCH /api/settings", async () => {
    const instance = await start();
    const saved = await instance.app.request("http://127.0.0.1:3000/api/settings", {
      method: "PATCH",
      headers: adminHeaders({ origin: TEST_ORIGIN }),
      body: JSON.stringify({ timezone: "America/New_York", timezoneConfirmed: true }),
    });
    expect(saved.status).toBe(200);
    const body = await saved.json() as { settings: { timezone?: string; timezoneConfirmed?: boolean } };
    expect(body.settings.timezone).toBe("America/New_York");
    expect(body.settings.timezoneConfirmed).toBe(true);
  });

  it("renames a Space with PATCH /api/spaces/:id", async () => {
    const instance = await start();
    const renamed = await instance.app.request("http://127.0.0.1:3000/api/spaces/spc_default", {
      method: "PATCH",
      headers: adminHeaders({ origin: TEST_ORIGIN }),
      body: JSON.stringify({ name: "Personal" }),
    });
    expect(renamed.status).toBe(200);
    const body = await renamed.json() as { space: { name: string } };
    expect(body.space.name).toBe("Personal");
  });

  it("tests a loopback MCP endpoint and does not echo the secret", async () => {
    const instance = await start();
    const created = await instance.app.request("http://127.0.0.1:3000/api/keys", {
      method: "POST",
      headers: adminHeaders({ origin: TEST_ORIGIN }),
      body: JSON.stringify({ label: "alfred" }),
    });
    const keyBody = await created.json() as { token: string };
    const bound = await new Promise<{ port: number; close: () => void }>((resolve, reject) => {
      const server = serve({ fetch: instance.app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
        resolve({ port: info.port, close: () => server.close() });
      });
      server.on("error", reject);
    });
    servers.push(bound);
    const port = bound.port;
    const tested = await instance.app.request("http://127.0.0.1:3000/api/connect/test", {
      method: "POST",
      headers: adminHeaders({ origin: TEST_ORIGIN }),
      body: JSON.stringify({ endpoint: `http://127.0.0.1:${port}`, secret: keyBody.token }),
    });
    expect(tested.status).toBe(200);
    const body = await tested.json() as { ok: boolean; result: string };
    expect(body.ok, body.result).toBe(true);
    expect(body.result).toBe(`Tested http://127.0.0.1:${port}/mcp — initialize succeeded`);
    expect(JSON.stringify(body)).not.toContain(keyBody.token);
  });

  it("refuses a connection test to a host outside the allowlist", async () => {
    const instance = await start();
    const tested = await instance.app.request("http://127.0.0.1:3000/api/connect/test", {
      method: "POST",
      headers: adminHeaders({ origin: TEST_ORIGIN }),
      body: JSON.stringify({ endpoint: "https://example.com", secret: "omcp_not_a_real_key" }),
    });
    expect(tested.status).toBe(200);
    const body = await tested.json() as { ok: boolean; result: string };
    expect(body.ok).toBe(false);
    expect(body.result).toContain("endpoint host is not allowed");
  });
});
