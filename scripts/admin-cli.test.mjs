import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_DIR = resolve(ROOT, "apps/server");
const HOOK = "unit-test-secret-encryption-key-2026";
const tempDirs = [];

const CLIS = [
  { name: "admin:reset-first-run", script: "scripts/reset-first-run.mjs", args: [], okText: "First run reset to step one." },
  { name: "admin:hosts", script: "scripts/admin-hosts.mjs", args: ["--reset"], okText: "Cleared persisted allowed hosts" },
  { name: "admin:recover", script: "scripts/admin-recover.mjs", args: [], okText: "Admin recovery complete." },
  { name: "admin:setup-code", script: "scripts/admin-setup-code.mjs", args: [], okText: "Setup code expires" },
];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function migratedDb(prefix) {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dataDir);
  const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
  const notes = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);
  const db = await core.createDbClient({ pgliteDataDir: dataDir });
  await core.prepareDatabase({
    db,
    migrations: [...core.CORE_MIGRATIONS, ...notes.NOTES_MIGRATIONS],
    stateDir: dataDir,
    backupDir: join(dataDir, "backups"),
    hookKey: HOOK,
  });
  await db.query(
    `insert into board_settings (key, value, updated_at) values ('first_run', $1, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify({ status: "done", step: "done", memberId: null, keyId: null, updatedAt: new Date().toISOString() })],
  );
  await db.close();
  return dataDir;
}

function runCli(script, args, cwd, env) {
  return spawnSync(process.execPath, [resolve(ROOT, script), ...args], {
    cwd,
    env: { ...process.env, OPEN_MCP_HOOK_KEY: HOOK, DATABASE_URL: "", ...env },
    encoding: "utf8",
  });
}

describe("admin CLI data directory resolution", () => {
  it("resolves the default data dir to apps/server/.open-mcp-data from every cwd", async () => {
    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const expected = resolve(SERVER_DIR, ".open-mcp-data");
    expect(core.resolvePgliteDataDir({})).toBe(expected);
    expect(core.resolvePgliteDataDir({ PGLITE_DATA_DIR: ".open-mcp-data" })).toBe(expected);
  });

  for (const cli of CLIS) {
    it(`${cli.name} hits the same DB from the repo root, apps/server, and an unrelated cwd`, async () => {
      const dataDir = await migratedDb("omcp-admin-cli-");
      const unrelated = mkdtempSync(join(tmpdir(), "omcp-admin-cwd-"));
      tempDirs.push(unrelated);
      for (const cwd of [ROOT, SERVER_DIR, unrelated]) {
        const result = runCli(cli.script, cli.args, cwd, { PGLITE_DATA_DIR: dataDir });
        expect(result.status, `${cli.name} from ${cwd}\n${result.stderr}\n${result.stdout}`).toBe(0);
        expect(result.stdout).toContain(`Data directory: ${dataDir}`);
        expect(`${result.stdout}\n${result.stderr}`).toContain(cli.okText);
      }
      expect(existsSync(join(ROOT, ".open-mcp-data"))).toBe(false);
      expect(existsSync(join(unrelated, ".open-mcp-data"))).toBe(false);
    });

    it(`${cli.name} refuses a missing data dir and creates nothing`, () => {
      const missing = join(tmpdir(), `omcp-admin-missing-${Date.now()}-${cli.name.replace(":", "-")}`);
      const result = runCli(cli.script, cli.args, ROOT, { PGLITE_DATA_DIR: missing });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain(missing);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/does not exist|never creates a database/i);
      expect(existsSync(missing)).toBe(false);
    });

    it(`${cli.name} refuses an empty or unmigrated data dir`, async () => {
      const empty = mkdtempSync(join(tmpdir(), "omcp-admin-empty-"));
      tempDirs.push(empty);
      const emptyResult = runCli(cli.script, cli.args, ROOT, { PGLITE_DATA_DIR: empty });
      expect(emptyResult.status).not.toBe(0);
      expect(`${emptyResult.stdout}\n${emptyResult.stderr}`).toContain(empty);
      expect(readdirSync(empty)).toEqual([]);

      const unmigrated = mkdtempSync(join(tmpdir(), "omcp-admin-unmigrated-"));
      tempDirs.push(unmigrated);
      const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
      const db = await core.createDbClient({ pgliteDataDir: unmigrated });
      await db.close();
      const before = readdirSync(unmigrated).sort();
      const unmigratedResult = runCli(cli.script, cli.args, ROOT, { PGLITE_DATA_DIR: unmigrated });
      expect(unmigratedResult.status).not.toBe(0);
      expect(`${unmigratedResult.stdout}\n${unmigratedResult.stderr}`).toMatch(/no migrations applied/i);
      expect(before.includes("PG_VERSION")).toBe(true);
    });
  }

  it("honours a PGLITE_DATA_DIR override", async () => {
    const dataDir = await migratedDb("omcp-admin-override-");
    const other = await migratedDb("omcp-admin-other-");
    const result = runCli("scripts/reset-first-run.mjs", [], ROOT, { PGLITE_DATA_DIR: dataDir });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Data directory: ${dataDir}`);

    const core = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const target = await core.createDbClient({ pgliteDataDir: dataDir });
    const untouched = await core.createDbClient({ pgliteDataDir: other });
    try {
      const reset = await target.query("select value from board_settings where key = 'first_run'");
      const kept = await untouched.query("select value from board_settings where key = 'first_run'");
      expect(JSON.parse(reset.rows[0].value).status).toBe("in_progress");
      expect(JSON.parse(kept.rows[0].value).status).toBe("done");
    } finally {
      await target.close();
      await untouched.close();
    }
  });
});
