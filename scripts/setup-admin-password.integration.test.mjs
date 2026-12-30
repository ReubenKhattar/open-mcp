import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findFreePort } from "./port.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = resolve(ROOT, "scripts/setup.mjs");
const tempDirs = [];

function runSetup(args) {
  return new Promise((resolveResult) => {
    const child = spawn(process.execPath, ["--", SETUP, ...args], {
      cwd: ROOT,
      env: { ...process.env, PORT: "", HOST: "127.0.0.1" },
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

describe("scripts/setup.mjs admin password", () => {
  it("generates and persists ADMIN_PASSWORD without clobbering an existing value", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-admin-"));
    tempDirs.push(dir);
    const envPath = join(dir, ".env");
    const port = await findFreePort({ startPort: 45000, host: "127.0.0.1", maxAttempts: 200 });
    const first = await runSetup([
      "--non-interactive",
      "--label",
      "setup-admin-test",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      envPath,
      "--data-dir",
      join(dir, "data"),
    ]);
    expect(first.code, first.output).toBe(0);
    const created = readFileSync(envPath, "utf8");
    const match = /^ADMIN_PASSWORD=(.+)$/m.exec(created);
    expect(match?.[1]?.length).toBeGreaterThanOrEqual(24);
    expect(first.output).toContain("Admin password (shown once)");
    expect(first.output).toContain(match[1]);
    if (process.platform !== "win32") {
      expect(statSync(envPath).mode & 0o777).toBe(0o600);
    }

    writeFileSync(envPath, created.replace(/^ADMIN_PASSWORD=.*$/m, "ADMIN_PASSWORD=existing-admin-password-value"));
    const second = await runSetup([
      "--non-interactive",
      "--label",
      "setup-admin-test",
      "--owner",
      "Roob",
      "--port",
      String(port),
      "--env-file",
      envPath,
      "--data-dir",
      join(dir, "data-2"),
    ]);
    expect(second.code, second.output).toBe(0);
    expect(readFileSync(envPath, "utf8")).toContain("ADMIN_PASSWORD=existing-admin-password-value");
    expect(second.output).not.toContain("existing-admin-password-value");
    expect(second.output).not.toContain("Admin password (shown once)");
  }, 60000);
});
