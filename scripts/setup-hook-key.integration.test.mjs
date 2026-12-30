import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findFreePort } from "./port.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = resolve(ROOT, "scripts/setup.mjs");
const tempDirs = [];

function runSetup(args, env) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, ["--", SETUP, ...args], {
      cwd: ROOT,
      env: { ...process.env, PORT: "", HOST: "127.0.0.1", ...env },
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

describe("scripts/setup.mjs hook key reuse", () => {
  it("reuses OPEN_MCP_HOOK_KEY from the environment and legacy NOTE_HOOK_KEY", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-hook-"));
    tempDirs.push(dir);
    const port = await findFreePort({ startPort: 45400, host: "127.0.0.1", maxAttempts: 200 });
    const envKey = "env-hook-key-reuse-value-2026";
    const created = await runSetup([
      "--non-interactive",
      "--label",
      "setup-hook-env",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      join(dir, ".env"),
      "--data-dir",
      join(dir, "data"),
    ], { OPEN_MCP_HOOK_KEY: envKey, NOTE_HOOK_KEY: "" });
    expect(created.code).toBe(0);
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain(`OPEN_MCP_HOOK_KEY=${envKey}`);

    const legacyDir = mkdtempSync(join(tmpdir(), "open-mcp-setup-legacy-"));
    tempDirs.push(legacyDir);
    const legacyKey = "legacy-note-hook-key-2026";
    const legacyEnv = join(legacyDir, ".env");
    writeFileSync(legacyEnv, `PORT=${port}\nHOST=127.0.0.1\nNOTE_HOOK_KEY=${legacyKey}\nADMIN_PASSWORD=existing-admin-password-value\n`);
    const legacyPort = await findFreePort({ startPort: 45600, host: "127.0.0.1", maxAttempts: 200 });
    const reused = await runSetup([
      "--non-interactive",
      "--label",
      "setup-hook-legacy",
      "--owner",
      "Roob",
      "--port",
      String(legacyPort),
      "--env-file",
      legacyEnv,
      "--data-dir",
      join(legacyDir, "data"),
    ], { OPEN_MCP_HOOK_KEY: "", NOTE_HOOK_KEY: "" });
    expect(reused.code).toBe(0);
    const text = readFileSync(legacyEnv, "utf8");
    expect(text).toContain(`NOTE_HOOK_KEY=${legacyKey}`);
    expect(text).toContain(`OPEN_MCP_HOOK_KEY=${legacyKey}`);
  }, 60000);
});
