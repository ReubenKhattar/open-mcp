import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import {
  adminJson,
  createKey,
  keyJson,
  mcpCall,
  startScopeApp,
  TEST_ADMIN_PASSWORD,
} from "./key-scope-helpers.js";

const MESSAGE = "old key still active, revoke it when clients are switched";

describe("API key rotate response", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    instance = await startScopeApp();
  });

  afterAll(async () => {
    await instance.close();
  });

  it("keeps the old key active until revoke and reports that in REST and MCP", async () => {
    const original = await createKey(instance, { label: "rotate-explicit" });
    const oldPrefix = String((original.key as { tokenPrefix?: string }).tokenPrefix ?? "");

    const rest = await adminJson(instance, `/api/keys/${original.id}/rotate`, { method: "POST", body: "{}" });
    expect(rest.res.status).toBe(201);
    expect(rest.body.oldKeyStillActive).toBe(true);
    expect(rest.body.oldKeyId).toBe(original.id);
    expect(rest.body.oldKeyPrefix).toBe(oldPrefix);
    expect(rest.body.message).toBe(MESSAGE);
    expect(rest.text).not.toContain(original.token);

    const stillActive = await keyJson(instance, original.token, "/api/board");
    expect(stillActive.res.status).toBe(200);

    const mcpOriginal = await createKey(instance, { label: "rotate-explicit-mcp" });
    const mcpPrefix = String((mcpOriginal.key as { tokenPrefix?: string }).tokenPrefix ?? "");
    const mcp = await mcpCall(instance, TEST_ADMIN_PASSWORD, "rotate_api_key", {
      id: mcpOriginal.id,
      space: "spc_default",
    });
    expect(mcp.body.error, mcp.text).toBeUndefined();
    const payload = JSON.parse(mcp.text) as {
      oldKeyStillActive?: boolean;
      oldKeyId?: string;
      oldKeyPrefix?: string;
      message?: string;
      token?: string;
    };
    expect(payload.oldKeyStillActive).toBe(true);
    expect(payload.oldKeyId).toBe(mcpOriginal.id);
    expect(payload.oldKeyPrefix).toBe(mcpPrefix);
    expect(payload.message).toBe(MESSAGE);
    expect(mcp.text).not.toContain(mcpOriginal.token);
    expect(payload.token).toBeTruthy();

    const mcpOldStillActive = await keyJson(instance, mcpOriginal.token, "/api/board");
    expect(mcpOldStillActive.res.status).toBe(200);

    const revoked = await adminJson(instance, `/api/keys/${original.id}/revoke`, { method: "POST", body: "{}" });
    expect(revoked.res.status).toBe(200);
    const after = await keyJson(instance, original.token, "/api/board");
    expect(after.res.status).toBe(401);

    const mcpRevoked = await adminJson(instance, `/api/keys/${mcpOriginal.id}/revoke`, { method: "POST", body: "{}" });
    expect(mcpRevoked.res.status).toBe(200);
    const mcpAfter = await keyJson(instance, mcpOriginal.token, "/api/board");
    expect(mcpAfter.res.status).toBe(401);
  });
});
