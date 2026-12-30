import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import {
  assertSafeBind,
  DEFAULT_BIND_HOST,
  formatListenUrl,
  isLoopbackHost,
  listenLogLines,
  loadConfig,
} from "../src/server/config.js";

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function freePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
    server.on("error", reject);
  });
}

async function waitForOutput(child: ChildProcess, pattern: RegExp, timeoutMs = 15000): Promise<string> {
  return await new Promise((resolveOutput, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${pattern}. Output:\n${output}`));
    }, timeoutMs);

    const onData = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (pattern.test(output)) {
        cleanup();
        resolveOutput(output);
      }
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`Server exited with code ${code} before matching ${pattern}. Output:\n${output}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
    };

    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("exit", onExit);
  });
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolveStop();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveStop();
    });
  });
}

describe("open-mcp /mcp auth gating", () => {
  let instance: OpenMcpAppInstance;
  let token: string;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: "test-admin-password-not-a-secret",
    });
    const created = await instance.keyStore.createKey({ label: "auth-test" });
    token = created.token;
  });

  afterAll(async () => {
    await instance.close();
  });

  async function mcpPost(body: unknown, authorization?: string): Promise<Response> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (authorization) headers.authorization = authorization;
    return instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  it("returns 401 when Authorization is missing on tools/list and tools/call", async () => {
    const listRes = await mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(listRes.status).toBe(401);
    expect(listRes.headers.get("www-authenticate")).toContain("oauth-protected-resource");

    const callRes = await mcpPost({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_groups", arguments: {} },
    });
    expect(callRes.status).toBe(401);

    const initRes = await mcpPost({
      jsonrpc: "2.0",
      id: 3,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(initRes.status).toBe(401);
  });

  it("returns 401 for an invalid Bearer token on POST /mcp", async () => {
    const res = await mcpPost({ jsonrpc: "2.0", id: 4, method: "tools/list" }, "Bearer omcp_invalid_token");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("returns 200 for a valid omcp_ Bearer token on POST /mcp", async () => {
    const listRes = await mcpPost({ jsonrpc: "2.0", id: 5, method: "tools/list" }, `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    const json = (await listRes.json()) as { result: { tools: unknown[] } };
    expect(json.result.tools.length).toBeGreaterThan(0);

    const callRes = await mcpPost(
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_groups", arguments: {} } },
      `Bearer ${token}`,
    );
    expect(callRes.status).toBe(200);
  });

  it("keeps OAuth discovery endpoints publicly accessible", async () => {
    const protectedRes = await instance.app.request("http://127.0.0.1:3000/.well-known/oauth-protected-resource");
    expect(protectedRes.status).toBe(200);
    const protectedJson = (await protectedRes.json()) as { resource: string };
    expect(protectedJson.resource).toContain("/mcp");

    const asRes = await instance.app.request("http://127.0.0.1:3000/.well-known/oauth-authorization-server");
    expect(asRes.status).toBe(200);
    const asJson = (await asRes.json()) as { token_endpoint: string };
    expect(asJson.token_endpoint).toContain("/oauth/token");
  });
});

describe("loopback bind defaults and ADMIN_PASSWORD safeguard", () => {
  it("defaults HOST to 127.0.0.1", () => {
    const config = loadConfig({});
    expect(config.host).toBe(DEFAULT_BIND_HOST);
    expect(config.host).toBe("127.0.0.1");
    expect(isLoopbackHost(config.host)).toBe(true);
  });

  it("honors HOST overrides", () => {
    expect(loadConfig({ HOST: "0.0.0.0" }).host).toBe("0.0.0.0");
    expect(loadConfig({ HOST: "localhost" }).host).toBe("localhost");
    expect(loadConfig({ HOST: "[::1]" }).host).toBe("::1");
  });

  it("requires ADMIN_PASSWORD when binding a non-loopback address", () => {
    expect(() => assertSafeBind({ host: "127.0.0.1" })).not.toThrow();
    expect(() => assertSafeBind({ host: "::1" })).not.toThrow();
    expect(() => assertSafeBind({ host: "localhost" })).not.toThrow();
    expect(() => assertSafeBind({ host: "0.0.0.0" })).toThrow(/ADMIN_PASSWORD/);
    expect(() => assertSafeBind({ host: "::" })).toThrow(/ADMIN_PASSWORD/);
    expect(() => assertSafeBind({ host: "0.0.0.0", adminPassword: "local-dev-admin" })).not.toThrow();
    expect(() => assertSafeBind({ host: "0.0.0.0", adminToken: "local-dev-admin" })).not.toThrow();
  });

  it("logs the actual bound host and port on startup", () => {
    expect(formatListenUrl("127.0.0.1", 3000)).toBe("http://127.0.0.1:3000");
    expect(formatListenUrl("::1", 3000)).toBe("http://[::1]:3000");
    expect(listenLogLines({
      host: "127.0.0.1",
      port: 3456,
      serverName: "open-mcp",
      driver: "pglite",
      toolCount: 66,
    })).toEqual([
      '[open-mcp] "open-mcp" listening on http://127.0.0.1:3456',
      "[open-mcp] MCP endpoint: http://127.0.0.1:3456/mcp (db: pglite, tools: 66)",
    ]);
  });

  it("starts on the loopback default and prints the bound host", async () => {
    const port = await freePort();
    const child = spawn(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["exec", "tsx", "src/server/index.ts"], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "",
        PGLITE_DATA_DIR: "memory://",
        OPEN_MCP_HOOK_KEY: "unit-test-secret-encryption-key-2026",
      },
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });

    try {
      const output = await waitForOutput(child, /listening on http:\/\/127\.0\.0\.1:\d+/);
      expect(output).toContain(`http://127.0.0.1:${port}`);
      expect(output).not.toContain("http://localhost:");
    } finally {
      await stopChild(child);
    }
  }, 20000);

  it("fails fast when HOST is non-loopback and ADMIN_PASSWORD is unset", async () => {
    const port = await freePort();
    const child = spawn(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["exec", "tsx", "src/server/index.ts"], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "0.0.0.0",
        ADMIN_PASSWORD: "",
        ADMIN_TOKEN: "",
        PGLITE_DATA_DIR: "memory://",
        OPEN_MCP_HOOK_KEY: "unit-test-secret-encryption-key-2026",
      },
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });

    const result = await new Promise<{ code: number | null; output: string }>((resolveResult) => {
      let output = "";
      child.stdout?.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.stderr?.on("data", (chunk) => {
        output += chunk.toString();
      });
      child.on("exit", (code) => resolveResult({ code, output }));
    });

    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/ADMIN_PASSWORD/);
  }, 20000);
});
