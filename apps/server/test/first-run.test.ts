import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app";

const instances: OpenMcpAppInstance[] = [];

afterEach(async () => {
  while (instances.length) {
    const instance = instances.pop();
    await instance?.close();
  }
});

async function start(options: { password?: string; insecure?: boolean }) {
  const dataDir = mkdtempSync(join(tmpdir(), "omcp-first-run-"));
  const instance = await createOpenMcpApp({
    pgliteDataDir: dataDir,
    hookSecret: "unit-test-secret-encryption-key-2026",
    adminPassword: options.password ?? "",
    insecureOpenAdmin: options.insecure ?? false,
  });
  instances.push(instance);
  return instance;
}

describe("first-run state", () => {
  it("marks a password-protected boot as an upgrade and skips the wizard", async () => {
    const instance = await start({ password: "upgrade-admin-password" });
    const res = await instance.app.request("http://127.0.0.1/api/first-run", {
      headers: { authorization: "Bearer upgrade-admin-password" },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; installKind: string };
    expect(body.installKind).toBe("upgrade");
    expect(body.status).toBe("done");
  });

  it("marks a fresh insecure boot as in progress", async () => {
    const instance = await start({ insecure: true });
    const res = await instance.app.request("http://127.0.0.1/api/first-run");
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; installKind: string };
    expect(body.installKind).toBe("fresh");
    expect(body.status).toBe("in_progress");
  });
});
