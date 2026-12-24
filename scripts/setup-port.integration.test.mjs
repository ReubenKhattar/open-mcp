import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findFreePort } from "./port.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = resolve(ROOT, "scripts/setup.mjs");

/** @type {import("node:net").Server[]} */
const occupied = [];
/** @type {string[]} */
const tempDirs = [];

/**
 * @param {number} port
 * @param {string} [host]
 */
async function occupyPort(port, host = "127.0.0.1") {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen({ port, host, exclusive: true }, () => resolveListen(undefined));
  });
  occupied.push(server);
}

async function occupyDefaultPort() {
  try {
    await occupyPort(3000);
  } catch {
    // Port 3000 is already occupied in this environment; setup should still fall back.
  }
}

/**
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 */
function runSetup(args, env = {}) {
  return new Promise((resolveResult) => {
    // Node 20+ treats --env-file as a runtime flag unless `--` stops option parsing.
    const child = spawn(process.execPath, ["--", SETUP, ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: "",
        HOST: "127.0.0.1",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolveResult({ code: 1, output: `${output}\n[test] setup timed out` });
    }, 25000);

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

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (occupied.length) {
    const server = occupied.pop();
    if (!server) continue;
    await new Promise((resolveClose) => server.close(() => resolveClose(undefined)));
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/setup.mjs port collision handling", () => {
  it("falls back from an occupied default port and writes the chosen port", async () => {
    await occupyDefaultPort();
    const dir = makeTempDir();
    const envFile = join(dir, ".env");
    const dataDir = join(dir, "data");
    const result = await runSetup([
      "--non-interactive",
      "--label",
      "port-fallback-test",
      "--env-file",
      envFile,
      "--data-dir",
      dataDir,
    ]);
    expect(result.output).not.toMatch(/EADDRINUSE: address already in use/);
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/Default port 3000 is already in use/);
    expect(result.output).toMatch(/using free port \d+/);

    const envText = readFileSync(envFile, "utf8");
    const portMatch = envText.match(/^PORT=(\d+)$/m);
    expect(portMatch).toBeTruthy();
    const chosenPort = Number(portMatch?.[1]);
    expect(chosenPort).not.toBe(3000);
    expect(envText).toContain(`OPEN_MCP_BASE_URL=http://localhost:${chosenPort}`);
    expect(result.output).toContain(`http://localhost:${chosenPort}/mcp`);
    expect(result.output).toContain(`http://localhost:${chosenPort}/api/health`);
  }, 30000);

  it("fails fast when an explicit --port is already in use", async () => {
    const port = await findFreePort({ startPort: 43000, host: "127.0.0.1", maxAttempts: 200 });
    await occupyPort(port);
    const dir = makeTempDir();
    const result = await runSetup([
      "--non-interactive",
      "--label",
      "explicit-port-test",
      "--port",
      String(port),
      "--env-file",
      join(dir, ".env"),
      "--data-dir",
      join(dir, "data"),
    ]);

    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(new RegExp(`Port ${port} is already in use on 127\\.0\\.0\\.1`));
    expect(result.output).toMatch(/--port/);
    expect(result.output).not.toMatch(/EADDRINUSE: address already in use/);
    expect(result.output).not.toMatch(/setup complete/);
  }, 15000);

  it("fails fast when an explicit PORT environment override is already in use", async () => {
    const port = await findFreePort({ startPort: 44000, host: "127.0.0.1", maxAttempts: 200 });
    await occupyPort(port);
    const dir = makeTempDir();
    const result = await runSetup(
      [
        "--non-interactive",
        "--label",
        "explicit-env-port-test",
        "--env-file",
        join(dir, ".env"),
        "--data-dir",
        join(dir, "data"),
      ],
      { PORT: String(port) },
    );

    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(new RegExp(`Port ${port} is already in use on 127\\.0\\.0\\.1`));
    expect(result.output).not.toMatch(/setup complete/);
  }, 15000);
});
