import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import { browserHeaders, TEST_ADMIN_PASSWORD } from "./admin-auth.js";
import { createKey, keyJson, startScopeApp } from "./key-scope-helpers.js";

function cookieValue(header: string | null, name: string): string {
  const match = new RegExp(`${name}=([^;]+)`).exec(header ?? "");
  return match?.[1] ?? "";
}

describe("key scopes with admin auth, CSRF, and Origin", () => {
  let instance: OpenMcpAppInstance;
  let scopedToken: string;
  let keyId: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    const created = await createKey(instance, { label: "scoped-admin-check", access: "write" });
    scopedToken = created.token;
    keyId = created.id;
  });

  afterAll(async () => {
    await instance.close();
  });

  it("rejects a scoped key on an admin-only rotate route", async () => {
    const denied = await keyJson(instance, scopedToken, `/api/keys/${keyId}/rotate`, {
      method: "POST",
      body: "{}",
    });
    expect(denied.res.status).toBe(403);
    expect(denied.body).toMatchObject({
      error: "This action requires admin.",
      code: "admin_required",
    });
  });

  it("still runs the Origin check on a PR 4 admin route for a cookie session", async () => {
    const login = await instance.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = cookieValue(login.headers.get("set-cookie"), "omcp_admin");
    expect(cookie).toBeTruthy();

    const missing = await instance.app.request(`http://127.0.0.1:3000/api/keys/${keyId}/rotate`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `omcp_admin=${cookie}` },
      body: "{}",
    });
    expect(missing.status).toBe(403);
    expect(await missing.json()).toMatchObject({ code: "origin_not_allowed" });

    const forged = await instance.app.request(`http://127.0.0.1:3000/api/keys/${keyId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie: `omcp_admin=${cookie}`,
        authorization: `Bearer ${scopedToken}`,
        origin: "https://evil.example",
      },
      body: JSON.stringify({ access: "read" }),
    });
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("lets a cookie admin session read GET /api/settings and denies a scoped key", async () => {
    const login = await instance.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: browserHeaders(),
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = cookieValue(login.headers.get("set-cookie"), "omcp_admin");
    const settings = await instance.app.request("http://127.0.0.1:3000/api/settings", {
      headers: { cookie: `omcp_admin=${cookie}` },
    });
    expect(settings.status).toBe(200);

    const denied = await keyJson(instance, scopedToken, "/api/settings");
    expect(denied.res.status).toBe(403);
    expect(denied.body).toMatchObject({ code: "admin_required" });
  });
});
