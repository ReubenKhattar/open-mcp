import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) await instances.pop()?.close();
});

describe("security headers", () => {
  it("sets a strict Content-Security-Policy on API responses", async () => {
    const instance = await createOpenMcpApp({
      pgliteDataDir: "memory://",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: "test-admin-password-not-a-secret",
    });
    instances.push(instance);
    const res = await instance.app.request("http://127.0.0.1/api/health");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});
