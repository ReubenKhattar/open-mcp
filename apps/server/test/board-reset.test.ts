import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders, browserHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start() {
  const instance = await createOpenMcpApp({
    pgliteDataDir: mkdtempSync(join(tmpdir(), "omcp-reset-")),
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("POST /api/board/reset", () => {
  it("rejects a missing Space header, a wrong confirmation, and a missing Origin", async () => {
    const instance = await start();
    const missingSpace = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: (() => {
        const headers = adminHeaders();
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(missingSpace.status).toBe(400);
    expect(await missingSpace.json()).toMatchObject({ code: "space_required" });

    const wrong = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: adminHeaders({ "x-open-mcp-space": "spc_default" }),
      body: JSON.stringify({ scope: "space", confirm: "RESET" }),
    });
    expect(wrong.status).toBe(400);

    const noOrigin = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: { "content-type": "application/json", "x-open-mcp-space": "spc_default" },
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(noOrigin.status).toBe(403);

    const anonymous = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: browserHeaders({ origin: "http://127.0.0.1", "x-open-mcp-space": "spc_default" }),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(anonymous.status).toBe(401);
  });

  it("resets the current Space after a typed confirmation and writes an audit row", async () => {
    const instance = await start();
    const created = await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ title: "Reset me", kind: "task", body: "gone" }),
    });
    expect(created.status).toBe(201);

    const reset = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: adminHeaders({ "x-open-mcp-space": "spc_default", origin: "http://127.0.0.1" }),
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(reset.status).toBe(200);
    const listed = await instance.app.request("http://127.0.0.1/api/board", { headers: adminHeaders({ "x-open-mcp-space": "spc_default" }) });
    const body = await listed.json() as { notes: { title: string }[] };
    expect(body.notes.some((note) => note.title === "Reset me")).toBe(false);

    const audit = await instance.db.query<{ action: string; space_id: string }>(
      "select action, space_id from admin_audit_log where action = 'space_reset'",
    );
    expect(audit.rows[0]).toMatchObject({ action: "space_reset", space_id: "board" });
  });

  it("rejects a browser reset with a bad Origin", async () => {
    const instance = await start();
    const login = await instance.app.request("http://127.0.0.1/api/auth/login", {
      method: "POST",
      headers: browserHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const res = await instance.app.request("http://127.0.0.1/api/board/reset", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        origin: "https://evil.example",
        "x-open-mcp-space": "spc_default",
      },
      body: JSON.stringify({ scope: "space", confirm: "Default" }),
    });
    expect(res.status).toBe(403);
  });
});
