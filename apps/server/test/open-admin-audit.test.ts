import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { browserHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

describe("open-admin audit middleware", () => {
  it("writes one audit row for one open-admin mutation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const instance = await createOpenMcpApp({
      pgliteDataDir: "memory://",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    instances.push(instance);
    warn.mockRestore();

    const created = await instance.app.request("http://127.0.0.1/api/spaces", {
      method: "POST",
      headers: browserHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ name: "Work", slug: "work" }),
    });
    expect(created.status).toBe(201);

    const rows = await instance.db.query<{ action: string; entity_id: string }>(
      "select action, entity_id from admin_audit_log where action = 'open_admin_mutation' and entity_id = '/api/spaces'",
    );
    expect(rows.rows).toHaveLength(1);
  });
});
