import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

describe("GET /api/board/export", () => {
  it("returns a JSON blob for fetch with the Space header", async () => {
    const instance = await createOpenMcpApp({
      pgliteDataDir: "memory://",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    instances.push(instance);
    const missing = await instance.app.request("http://127.0.0.1/api/board/export?scope=space", {
      headers: (() => {
        const headers = adminHeaders();
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
    });
    expect(missing.status).toBe(400);

    const space = await instance.app.request("http://127.0.0.1/api/board/export?scope=space", {
      headers: adminHeaders({ "x-open-mcp-space": "spc_default" }),
    });
    expect(space.status).toBe(200);
    expect(space.headers.get("content-type") ?? "").toMatch(/application\/json/);
    const spaceBody = await space.json() as { scope: string; spaceId: string; notes: unknown[] };
    expect(spaceBody.scope).toBe("space");
    expect(spaceBody.spaceId).toBe("spc_default");

    const board = await instance.app.request("http://127.0.0.1/api/board/export?scope=board", {
      headers: (() => {
        const headers = adminHeaders();
        delete headers["X-Open-MCP-Space"];
        return headers;
      })(),
    });
    expect(board.status).toBe(200);
    const boardBody = await board.json() as { scope: string; spaces: unknown[] };
    expect(boardBody.scope).toBe("board");
    expect(boardBody.spaces.length).toBeGreaterThan(0);
  });
});
