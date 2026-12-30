import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

describe("POST /api/keys/:id/rotate", () => {
  it("creates a replacement, leaves the old key active, and returns the old key id and prefix", async () => {
    const instance = await createOpenMcpApp({
      pgliteDataDir: "memory://",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    instances.push(instance);
    const created = await instance.app.request("http://127.0.0.1/api/keys", {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
      body: JSON.stringify({ label: "alfred" }),
    });
    expect(created.status).toBe(201);
    const body = await created.json() as { key: { id: string; tokenPrefix: string }; token: string };

    const rotated = await instance.app.request(`http://127.0.0.1/api/keys/${body.key.id}/rotate`, {
      method: "POST",
      headers: adminHeaders({ origin: "http://127.0.0.1" }),
    });
    expect(rotated.status).toBe(201);
    const next = await rotated.json() as {
      token: string;
      key: { id: string; status: string };
      oldKeyStillActive: boolean;
      oldKeyId: string;
      oldKeyPrefix: string;
    };
    expect(next.token.startsWith("omcp_")).toBe(true);
    expect(next.token).not.toBe(body.token);
    expect(next.key.id).not.toBe(body.key.id);
    expect(next.oldKeyStillActive).toBe(true);
    expect(next.oldKeyId).toBe(body.key.id);
    expect(next.oldKeyPrefix).toBe(body.key.tokenPrefix);

    const listed = await instance.app.request("http://127.0.0.1/api/keys", { headers: adminHeaders() });
    const keys = (await listed.json() as { keys: { id: string; status: string }[] }).keys;
    expect(keys.find((key) => key.id === body.key.id)?.status).toBe("active");
    expect(keys.find((key) => key.id === next.key.id)?.status).toBe("active");
  });
});
