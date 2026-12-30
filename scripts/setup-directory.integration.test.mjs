import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

describe("scripts/setup.mjs directory seeding", () => {
  it("seeds the owner and optional bot without requiring an assignment group", async () => {
    const dir = mkdtempSync(join(tmpdir(), "open-mcp-setup-dir-"));
    tempDirs.push(dir);
    const dataDir = join(dir, "data");
    const port = await findFreePort({ startPort: 45200, host: "127.0.0.1", maxAttempts: 200 });
    const result = await runSetup([
      "--non-interactive",
      "--label",
      "setup-directory-test",
      "--port",
      String(port),
      "--owner",
      "Roob",
      "--owner-handle",
      "roob",
      "--bot",
      "Alfred",
      "--bot-handle",
      "alfred",
      "--bot-role",
      "Chief of Staff",
      "--bot-webhook",
      "http://127.0.0.1:9/alfred",
      "--bot-secret",
      "setup-secret-value",
      "--env-file",
      join(dir, ".env"),
      "--data-dir",
      dataDir,
    ]);

    expect(result.code).toBe(0);
    expect(result.output).toContain("Directory owner : Roob (@roob)");
    expect(result.output).toContain("Directory bot   : Alfred (@alfred)");
    expect(result.output).not.toContain("setup-secret-value");
    expect(result.output).not.toMatch(/Assignment group:/);

    const coreMod = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const notesMod = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
    const db = await coreMod.createDbClient({ pgliteDataDir: dataDir });
    try {
      await coreMod.runMigrations(db, [...coreMod.CORE_MIGRATIONS, ...notesMod.NOTES_MIGRATIONS]);
      const store = new notesMod.NotesStore(db);
      const members = await store.listMembers();
      expect(members.some((m) => m.handle === "roob" && m.kind === "user")).toBe(true);
      const bot = members.find((m) => m.handle === "alfred");
      expect(bot?.kind).toBe("bot");
      expect(bot?.role).toBe("Chief of Staff");
      expect(bot?.hasWebhookSecret).toBe(true);
      expect(JSON.stringify(members)).not.toContain("setup-secret-value");
      expect(await store.listGroups()).toEqual([]);
    } finally {
      await db.close();
    }
  }, 45000);
});
