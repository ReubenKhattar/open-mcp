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
  it("marks an empty password-protected boot as a fresh install", async () => {
    const instance = await start({ password: "upgrade-admin-password" });
    const res = await instance.app.request("http://127.0.0.1/api/first-run", {
      headers: { authorization: "Bearer upgrade-admin-password" },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; installKind: string };
    expect(body.installKind).toBe("fresh");
    expect(body.status).toBe("in_progress");
  });

  it("keeps a skipped first run skipped when a later step patch arrives", async () => {
    const instance = await start({ insecure: true });
    const skipped = await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "skipped", step: "done" }),
    });
    expect(skipped.status).toBe(200);
    const stale = await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "in_progress", step: "spaces" }),
    });
    expect(stale.status).toBe(200);
    const body = await stale.json() as { status: string };
    expect(body.status).toBe("skipped");
  });

  it("marks a fresh insecure boot as in progress", async () => {
    const instance = await start({ insecure: true });
    const res = await instance.app.request("http://127.0.0.1/api/first-run");
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; installKind: string };
    expect(body.installKind).toBe("fresh");
    expect(body.status).toBe("in_progress");
  });

  it("restarts a finished first run at the password step", async () => {
    const instance = await start({ insecure: true });
    await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "done", step: "done", memberId: "mem_1", keyId: "key_1" }),
    });
    const restarted = await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "in_progress", step: "restart" }),
    });
    expect(restarted.status).toBe(200);
    const body = await restarted.json() as { status: string; step: string; memberId: string | null; keyId: string | null };
    expect(body.status).toBe("in_progress");
    expect(body.step).toBe("password");
    expect(body.memberId).toBeNull();
    expect(body.keyId).toBeNull();
  });

  it("resumes a skipped first run at the stored step", async () => {
    const instance = await start({ insecure: true });
    await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "in_progress", step: "path" }),
    });
    await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "skipped" }),
    });
    const resumed = await instance.app.request("http://127.0.0.1/api/first-run", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
      body: JSON.stringify({ status: "in_progress", step: "resume" }),
    });
    const body = await resumed.json() as { status: string; step: string };
    expect(body.status).toBe("in_progress");
    expect(body.step).toBe("path");
  });
});
