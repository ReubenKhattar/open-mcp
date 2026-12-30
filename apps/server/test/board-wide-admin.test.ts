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
    expect(isBoardWideApiPath("/api/directory")).toBe(false);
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
});
