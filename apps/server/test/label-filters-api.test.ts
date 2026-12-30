import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("global hook label filter REST and MCP", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  async function json(path: string, init?: RequestInit) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...init,
      headers: { ...adminHeaders(), ...(init?.headers ?? {}) },
    });
    return { res, body: await res.json() as Record<string, unknown> };
  }

  it("round-trips include and exclude filters over REST", async () => {
    const created = await json("/api/hooks", {
      method: "POST",
      body: JSON.stringify({
        name: "Filtered firehose",
        url: "http://127.0.0.1:9/filtered",
        webhookLabels: [" For:alfred ", "- Watchdog "],
      }),
    });
    expect(created.res.status).toBe(201);
    const hook = created.body.hook as { id: string; webhookLabels: string[] };
    expect(hook.webhookLabels).toEqual(["for:alfred", "-watchdog"]);

    const listed = await json("/api/hooks");
    const hooks = listed.body.hooks as { id: string; webhookLabels: string[] }[];
    expect(hooks.find((item) => item.id === hook.id)?.webhookLabels).toEqual(["for:alfred", "-watchdog"]);

    const updated = await json("/api/hooks", {
      method: "POST",
      body: JSON.stringify({
        id: hook.id,
        name: "Filtered firehose",
        url: "http://127.0.0.1:9/filtered",
        webhook_labels: ["-watchdog"],
      }),
    });
    expect((updated.body.hook as { webhookLabels: string[] }).webhookLabels).toEqual(["-watchdog"]);

    const rejected = await json("/api/hooks", {
      method: "POST",
      body: JSON.stringify({
        name: "Bad filter",
        url: "http://127.0.0.1:9/bad",
        webhookLabels: ["-"],
      }),
    });
    expect(rejected.res.status).toBe(400);
  });

  it("round-trips filters over MCP create and list", async () => {
    const keyRes = await json("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "filter-agent" }),
    });
    const apiKey = String(keyRes.body.token ?? "");
    expect(apiKey.startsWith("omcp_")).toBe(true);

    async function mcp(name: string, args: Record<string, unknown>) {
      const res = await instance.app.request("http://127.0.0.1:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: { ...args, space: "spc_default" } },
        }),
      });
      return await res.json() as { result?: { content?: { text?: string }[] }; error?: unknown };
    }

    const created = await mcp("create_global_webhook", {
      name: "MCP firehose",
      url: "http://127.0.0.1:9/mcp",
      webhook_labels: ["for:alfred", "-watchdog"],
    });
    const text = created.result?.content?.[0]?.text ?? "";
    expect(text).toContain("for:alfred");
    expect(text).toContain("-watchdog");

    const listed = await mcp("list_global_webhooks", {});
    expect(listed.result?.content?.[0]?.text ?? "").toContain("label_filters: for:alfred,-watchdog");
  });
});
