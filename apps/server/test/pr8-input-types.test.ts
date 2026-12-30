import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

async function start() {
  const instance = await createOpenMcpApp({
    pgliteDataDir: "memory://",
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: TEST_ADMIN_PASSWORD,
  });
  instances.push(instance);
  return instance;
}

describe("PR 8 JSON input types", () => {
  it("returns 400 invalid_input for non-string Space, first-run, host, and Public URL fields", async () => {
    const instance = await start();
    const headers = adminHeaders({ origin: "http://127.0.0.1" });

    const cases: Array<{ path: string; method: string; body: unknown; field: string }> = [
      { path: "/api/spaces", method: "POST", body: { name: { a: 1 } }, field: "name" },
      { path: "/api/spaces", method: "POST", body: { name: 12 }, field: "name" },
      { path: "/api/spaces/spc_default", method: "PATCH", body: { name: { a: 1 } }, field: "name" },
      { path: "/api/first-run", method: "PATCH", body: { step: { a: 1 } }, field: "step" },
      { path: "/api/first-run", method: "PATCH", body: { status: 1 }, field: "status" },
      { path: "/api/allowed-hosts", method: "POST", body: { host: { a: 1 }, confirm: true }, field: "host" },
      { path: "/api/public-url", method: "PATCH", body: { publicUrl: { a: 1 }, confirmPublicUrl: true }, field: "publicUrl" },
      { path: "/api/settings", method: "PATCH", body: { timezone: { a: 1 } }, field: "timezone" },
      { path: "/api/board/reset", method: "POST", body: { scope: "space", confirm: { a: 1 } }, field: "confirm" },
    ];

    for (const item of cases) {
      const res = await instance.app.request(`http://127.0.0.1${item.path}`, {
        method: item.method,
        headers,
        body: JSON.stringify(item.body),
      });
      expect(res.status, item.field).toBe(400);
      expect(await res.json(), item.field).toMatchObject({ code: "invalid_input" });
    }

    const resume = await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ resume: "yes" }),
    });
    expect(resume.status).toBe(400);
    expect(await resume.json()).toEqual({ error: "resume must be a boolean.", code: "invalid_input" });

    const spaces = await instance.app.request("http://127.0.0.1/api/spaces", { headers });
    const listed = await spaces.json() as { spaces: { name: string }[] };
    expect(listed.spaces.some((space) => space.name === "[object Object]" || space.name === "12")).toBe(false);
  });
});
