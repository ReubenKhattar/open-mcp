import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findFreePort } from "./port.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = resolve(ROOT, "scripts/setup.mjs");
const tempDirs = [];

function runSetup(args, extraEnv = {}) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, ["--", SETUP, ...args], {
      cwd: ROOT,
      env: { ...process.env, PORT: "", HOST: "127.0.0.1", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolveResult({ code: 1, output: `${output}\n[test] setup timed out` });
    }, 40000);
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolveResult({ code: code ?? 1, output });
    });
  });
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/setup.mjs open admin and first run", () => {
  it("with open admin writes no password, mints no key unless --label is passed, and marks a fresh install", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-open-admin-"));
    tempDirs.push(dir);
    const envPath = join(dir, ".env");
    const dataDir = join(dir, "data");
    const port = await findFreePort({ startPort: 45400, host: "127.0.0.1", maxAttempts: 200 });
    const result = await runSetup([
      "--non-interactive",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      envPath,
      "--data-dir",
      dataDir,
    ], { OPEN_MCP_INSECURE_OPEN_ADMIN: "1" });

    expect(result.code).toBe(0);
    const envText = readFileSync(envPath, "utf8");
    expect(envText).not.toMatch(/^ADMIN_PASSWORD=.+$/m);
    expect(result.output).not.toContain("API key (once)");
    expect(result.output).toContain("API key         : not minted");
    expect(result.output).toContain("Install kind    : fresh");

    const coreMod = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await coreMod.createDbClient({ pgliteDataDir: dataDir });
    try {
      const store = new coreMod.AdminStore(db);
      expect(await store.getSetting("install_kind")).toBe("fresh");
      const firstRun = JSON.parse((await store.getSetting("first_run")) || "{}");
      expect(firstRun.status).toBe("in_progress");
      const keys = await db.query("select id from mcp_keys");
      expect(keys.rows).toEqual([]);
    } finally {
      await db.close();
    }
  }, 60000);

  it("mints a key during open admin only when --label asks for one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-open-admin-label-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const port = await findFreePort({ startPort: 45600, host: "127.0.0.1", maxAttempts: 200 });
    const result = await runSetup([
      "--non-interactive",
      "--label",
      "asked-agent",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      join(dir, ".env"),
      "--data-dir",
      dataDir,
    ], { OPEN_MCP_INSECURE_OPEN_ADMIN: "1" });

    expect(result.code).toBe(0);
    expect(result.output).toContain("API key label   : asked-agent");
    expect(readFileSync(join(dir, ".env"), "utf8")).not.toMatch(/^ADMIN_PASSWORD=.+$/m);

    const coreMod = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await coreMod.createDbClient({ pgliteDataDir: dataDir });
    try {
      const keys = await db.query("select label from mcp_keys");
      expect(keys.rows.map((row) => row.label)).toEqual(["asked-agent"]);
    } finally {
      await db.close();
    }
  }, 60000);

  it("rerunning setup on an existing database writes upgrade and does not restart first run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-upgrade-"));
    tempDirs.push(dir);
    const envPath = join(dir, ".env");
    const dataDir = join(dir, "data");
    const port = await findFreePort({ startPort: 45800, host: "127.0.0.1", maxAttempts: 200 });
    const first = await runSetup([
      "--non-interactive",
      "--label",
      "upgrade-seed",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      envPath,
      "--data-dir",
      dataDir,
    ]);
    expect(first.code).toBe(0);

    const coreMod = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const db = await coreMod.createDbClient({ pgliteDataDir: dataDir });
    try {
      const store = new coreMod.AdminStore(db);
      await store.setSetting("install_kind", "");
      await store.setSetting("first_run", "");
    } finally {
      await db.close();
    }

    const second = await runSetup([
      "--non-interactive",
      "--label",
      "upgrade-seed",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      envPath,
      "--data-dir",
      dataDir,
    ]);
    expect(second.code).toBe(0);
    expect(second.output).toContain("Install kind    : upgrade");

    const db2 = await coreMod.createDbClient({ pgliteDataDir: dataDir });
    try {
      const store = new coreMod.AdminStore(db2);
      expect(await store.getSetting("install_kind")).toBe("upgrade");
      expect(JSON.parse((await store.getSetting("first_run")) || "{}").status).toBe("done");
    } finally {
      await db2.close();
    }
  }, 60000);
});
