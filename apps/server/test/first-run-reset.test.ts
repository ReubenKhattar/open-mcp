import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AdminStore } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { readFirstRunState, resetFirstRunState } from "../src/server/first-run";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
  delete process.env.OPEN_MCP_RESET_FIRST_RUN;
});

async function start(dataDir: string) {
  const instance = await createOpenMcpApp({
    pgliteDataDir: dataDir,
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("first-run reset", () => {
  it("resets only the first-run row and leaves board data, keys, and credentials in place", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-first-run-reset-"));
    const instance = await start(dataDir);
    const headers = adminHeaders({ origin: "http://127.0.0.1" });

    await instance.app.request("http://127.0.0.1/api/board", {
      method: "POST",
      headers: { ...headers, "X-Open-MCP-Space": "spc_default" },
      body: JSON.stringify({ title: "Keep this record", kind: "task" }),
    });
    const keyRes = await instance.app.request("http://127.0.0.1/api/keys", {
      method: "POST",
      headers,
      body: JSON.stringify({ label: "reset-keep" }),
    });
    expect(keyRes.status).toBe(201);
    await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "done", step: "done" }),
    });

    const store = new AdminStore(instance.db);
    const before = {
      publicUrl: await store.getSetting("public_url"),
      installKind: await store.getSetting("install_kind"),
      password: await store.hasUiPassword(),
      keys: (await instance.app.request("http://127.0.0.1/api/keys", { headers }).then((res) => res.json()) as { keys: unknown[] }).keys.length,
      spaces: (await instance.app.request("http://127.0.0.1/api/spaces", { headers }).then((res) => res.json()) as { spaces: unknown[] }).spaces.length,
      members: (await instance.app.request("http://127.0.0.1/api/directory", { headers: { ...headers, "X-Open-MCP-Space": "spc_default" } }).then((res) => res.json()) as { members: unknown[] }).members.length,
    };

    const reset = await resetFirstRunState(instance.db);
    expect(reset).toMatchObject({ status: "in_progress", step: "password", memberId: null, keyId: null });
    const again = await resetFirstRunState(instance.db);
    expect(again).toMatchObject({ status: "in_progress", step: "password" });

    const run = await readFirstRunState(instance.db);
    expect(run.status).toBe("in_progress");
    expect(run.step).toBe("password");
    expect(await store.getSetting("public_url")).toBe(before.publicUrl);
    expect(await store.getSetting("install_kind")).toBe(before.installKind);
    expect(await store.hasUiPassword()).toBe(before.password);

    const notes = await instance.app.request("http://127.0.0.1/api/board", {
      headers: { ...headers, "X-Open-MCP-Space": "spc_default" },
    }).then((res) => res.json()) as { notes: { title: string }[] };
    expect(notes.notes.some((note) => note.title === "Keep this record")).toBe(true);
    const keys = await instance.app.request("http://127.0.0.1/api/keys", { headers }).then((res) => res.json()) as { keys: unknown[] };
    expect(keys.keys).toHaveLength(before.keys);
    const spaces = await instance.app.request("http://127.0.0.1/api/spaces", { headers }).then((res) => res.json()) as { spaces: unknown[] };
    expect(spaces.spaces).toHaveLength(before.spaces);
    const members = await instance.app.request("http://127.0.0.1/api/directory", {
      headers: { ...headers, "X-Open-MCP-Space": "spc_default" },
    }).then((res) => res.json()) as { members: unknown[] };
    expect(members.members).toHaveLength(before.members);

    const login = await instance.app.request("http://127.0.0.1/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
  });

  it("applies OPEN_MCP_RESET_FIRST_RUN on startup", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-first-run-env-"));
    const first = await start(dataDir);
    await first.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ status: "done", step: "done" }),
    });
    await first.close();
    instances.pop();

    process.env.OPEN_MCP_RESET_FIRST_RUN = "1";
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const second = await start(dataDir);
      const run = await second.app.request("http://127.0.0.1/api/first-run", {
        headers: adminHeaders(),
      }).then((res) => res.json()) as { status: string; step: string; installKind: string };
      expect(run.status).toBe("in_progress");
      expect(run.step).toBe("password");
      expect(warnings.join("\n")).toContain("OPEN_MCP_RESET_FIRST_RUN is set");
      expect(warnings.join("\n")).toContain("First run was reset");
      expect(warnings.join("\n")).toContain("Unset OPEN_MCP_RESET_FIRST_RUN");
    } finally {
      console.warn = originalWarn;
    }
  });
});
