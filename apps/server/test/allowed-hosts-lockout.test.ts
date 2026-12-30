import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { parseAllowedHostInput } from "../src/server/request-security";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start(dataDir?: string) {
  const instance = await createOpenMcpApp({
    pgliteDataDir: dataDir ?? mkdtempSync(join(tmpdir(), "omcp-hosts-")),
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("allowed host registration", () => {
  it("rejects junk host inputs", () => {
    for (const value of ["javascript:alert(1)", "*", "*.example.com", "https://user:pass@board.example", "https://board.example/path", "board example", "ftp://board.example"]) {
      const parsed = parseAllowedHostInput(value);
      expect("error" in parsed, value).toBe(true);
    }
    expect(parseAllowedHostInput("board.tailnet.ts.net")).toMatchObject({ host: "board.tailnet.ts.net" });
    expect(parseAllowedHostInput("https://board.tailnet.ts.net")).toMatchObject({ host: "board.tailnet.ts.net", https: true });
    expect(parseAllowedHostInput("127.0.0.1:3000")).toMatchObject({ host: "127.0.0.1" });
  });

  it("refuses to flip the scheme of the host serving the current request", async () => {
    const instance = await start();
    const first = await instance.app.request("http://127.0.0.1/api/allowed-hosts", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1", host: "127.0.0.1" }),
      body: JSON.stringify({ host: "https://127.0.0.1", confirm: true }),
    });
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ code: "host_scheme_conflict" });

    const stillHttp = await instance.app.request("http://127.0.0.1/api/allowed-hosts", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ host: "board.tailnet.ts.net", confirm: true }),
    });
    expect(stillHttp.status).toBe(200);
  });

  it("rejects junk registration payloads with 400", async () => {
    const instance = await start();
    for (const host of ["javascript:alert(1)", "*", "https://board.example/login", "board example"]) {
      const res = await instance.app.request("http://127.0.0.1/api/allowed-hosts", {
        method: "POST",
        headers: adminHeaders({ origin: "http://127.0.0.1" }),
        body: JSON.stringify({ host, confirm: true }),
      });
      expect(res.status, host).toBe(400);
    }
  });

  it("clears persisted hosts when OPEN_MCP_RESET_ALLOWED_HOSTS is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-hosts-reset-"));
    const first = await start(dir);
    const registered = await first.app.request("http://127.0.0.1/api/allowed-hosts", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ host: "board.tailnet.ts.net", confirm: true }),
    });
    expect(registered.status).toBe(200);
    await first.close();
    instances.pop();

    process.env.OPEN_MCP_RESET_ALLOWED_HOSTS = "1";
    try {
      const recovered = await start(dir);
      const listed = await recovered.app.request("http://127.0.0.1/api/allowed-hosts", {
        headers: adminHeaders(),
      });
      const body = await listed.json() as { hosts: { host: string }[] };
      expect(body.hosts.some((row) => row.host === "board.tailnet.ts.net")).toBe(false);
    } finally {
      delete process.env.OPEN_MCP_RESET_ALLOWED_HOSTS;
    }
  });
});
