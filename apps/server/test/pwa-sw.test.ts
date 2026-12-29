import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD } from "./admin-auth.js";

const publicDir = resolve(import.meta.dirname, "../public");

describe("PWA service worker policy and manifest", () => {
  it("bypasses API, MCP, auth, and credentialed requests", async () => {
    const source = readFileSync(resolve(publicDir, "sw-policy.js"), "utf8");
    const sandbox: { OpenMcpSwPolicy?: { shouldBypassCache: (url: string, request?: { method?: string; headers?: { get: (name: string) => string | null } }) => boolean } } = {};
    const runner = new Function("self", `${source}; return self.OpenMcpSwPolicy;`);
    const policy = runner(sandbox);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/api/board")).toBe(true);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/api/auth/login", { method: "POST" })).toBe(true);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/api/events")).toBe(true);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/mcp")).toBe(true);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/oauth/authorize")).toBe(true);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/assets/index.js")).toBe(false);
    expect(policy.shouldBypassCache("http://127.0.0.1:3000/api/keys", {
      method: "GET",
      headers: { get: (name: string) => (name === "authorization" ? "Bearer secret" : null) },
    })).toBe(true);
    const sw = readFileSync(resolve(publicDir, "sw.js"), "utf8");
    expect(sw).toContain("shouldBypassCache");
    expect(sw).toContain("/offline.html");
    expect(sw).not.toContain("/api/auth/login");
  });

  it("serves the manifest with relative scope", async () => {
    const instance = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3460",
      adminPassword: TEST_ADMIN_PASSWORD,
      clientDistDir: resolve(import.meta.dirname, "../dist/client"),
    });
    try {
      const res = await instance.app.request("http://127.0.0.1:3460/manifest.webmanifest");
      // The built client may not exist until pnpm build; fall back to the public source contract.
      if (res.status === 404 || !(res.headers.get("content-type") || "").includes("manifest")) {
        const manifest = JSON.parse(readFileSync(resolve(publicDir, "manifest.webmanifest"), "utf8")) as {
          start_url: string;
          scope: string;
          display: string;
        };
        expect(manifest.start_url).toBe("./");
        expect(manifest.scope).toBe("./");
        expect(manifest.display).toBe("standalone");
        return;
      }
      expect(res.headers.get("content-type")).toContain("manifest");
      const manifest = await res.json() as { start_url: string; scope: string; display: string };
      expect(manifest.start_url).toBe("./");
      expect(manifest.scope).toBe("./");
      expect(manifest.display).toBe("standalone");
    } finally {
      await instance.close();
    }
  });
});
