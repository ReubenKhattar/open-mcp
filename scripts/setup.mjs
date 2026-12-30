#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DEFAULT_SETUP_HOST,
  DEFAULT_SETUP_PORT,
  resolveSetupPort,
  rewriteBaseUrlPort,
} from "./port.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

function isServeBaseUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase().endsWith(".ts.net");
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const opts = {
    label: "",
    group: "",
    owner: "",
    ownerHandle: "",
    bot: "",
    botHandle: "",
    botRole: "",
    botWebhook: "",
    botSecret: "",
    port: "",
    baseUrl: "",
    dataDir: "",
    envFile: "",
    nonInteractive: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i] ?? "";
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--non-interactive" || arg === "-y") opts.nonInteractive = true;
    else if (arg === "--label") opts.label = next();
    else if (arg.startsWith("--label=")) opts.label = arg.slice("--label=".length);
    else if (arg === "--group") opts.group = next();
    else if (arg.startsWith("--group=")) opts.group = arg.slice("--group=".length);
    else if (arg === "--owner") opts.owner = next();
    else if (arg.startsWith("--owner=")) opts.owner = arg.slice("--owner=".length);
    else if (arg === "--owner-handle") opts.ownerHandle = next();
    else if (arg.startsWith("--owner-handle=")) opts.ownerHandle = arg.slice("--owner-handle=".length);
    else if (arg === "--bot") opts.bot = next();
    else if (arg.startsWith("--bot=")) opts.bot = arg.slice("--bot=".length);
    else if (arg === "--bot-handle") opts.botHandle = next();
    else if (arg.startsWith("--bot-handle=")) opts.botHandle = arg.slice("--bot-handle=".length);
    else if (arg === "--bot-role") opts.botRole = next();
    else if (arg.startsWith("--bot-role=")) opts.botRole = arg.slice("--bot-role=".length);
    else if (arg === "--bot-webhook") opts.botWebhook = next();
    else if (arg.startsWith("--bot-webhook=")) opts.botWebhook = arg.slice("--bot-webhook=".length);
    else if (arg === "--bot-secret") opts.botSecret = next();
    else if (arg.startsWith("--bot-secret=")) opts.botSecret = arg.slice("--bot-secret=".length);
    else if (arg === "--port") opts.port = next();
    else if (arg.startsWith("--port=")) opts.port = arg.slice("--port=".length);
    else if (arg === "--base-url") opts.baseUrl = next();
    else if (arg.startsWith("--base-url=")) opts.baseUrl = arg.slice("--base-url=".length);
    else if (arg === "--data-dir") opts.dataDir = next();
    else if (arg.startsWith("--data-dir=")) opts.dataDir = arg.slice("--data-dir=".length);
    else if (arg === "--env-file") opts.envFile = next();
    else if (arg.startsWith("--env-file=")) opts.envFile = arg.slice("--env-file=".length);
  }
  return opts;
}

function printHelp() {
  console.log(`open-mcp setup bootstrapper

Usage:
  pnpm run setup -- [options]

Options:
  --label <name>       Label for the initial omcp_ API key (default: default-agent)
  --owner <name>       Human owner seeded into the Directory (default: Owner)
  --owner-handle <h>   Optional owner handle (auto-derived from owner name)
  --bot <name>         Optional bot to onboard in the Directory
  --bot-handle <h>     Optional bot handle (auto-derived from bot name)
  --bot-role <role>    Optional bot role
  --bot-webhook <url>  Optional bot webhook URL
  --bot-secret <value> Optional bot webhook Bearer secret (never printed)
  --group <name>       Optional assignment group (queues are optional; 1-to-1 handoffs use Directory members)
  --port <port>        Server port written to .env (default: 3000). If omitted and 3000 is busy, setup picks a free port.
  --base-url <url>     Public/LAN base URL written to .env and registered as an allowed host (default: http://localhost:<port>)
  --data-dir <path>    PGlite storage directory (default: .open-mcp-data)
  --env-file <path>    Path to .env file to create if missing (default: ./.env)
  --non-interactive    Skip interactive prompts and use flags/defaults
  -h, --help           Show this help message

Setup writes OPEN_MCP_HOOK_KEY when it is missing. Setup never writes ADMIN_PASSWORD.
If .env has no hook key, setup reuses OPEN_MCP_HOOK_KEY from the environment, then legacy NOTE_HOOK_KEY.
Store OPEN_MCP_HOOK_KEY separately from backups, for example in a password manager.
Set a UI password from a local Board request, or use pnpm run admin:setup-code from a phone.
Agents use the omcp_ API key on /mcp, not the admin password.
The initial key is bound to the default Space (spc_default). Add Space is available in Settings and first run.
Take an on-demand encrypted backup with: pnpm run backup
Restore a backup with the server stopped:
  pnpm run restore -- --file <backup> --yes
If revoked-keys.json is corrupt, move it aside, then restore. CLI restore takes the disaster path.
`);
}

function existingHookKey(fileEnv = {}) {
  const candidates = [
    process.env.OPEN_MCP_HOOK_KEY,
    fileEnv.OPEN_MCP_HOOK_KEY,
    fileEnv.NOTE_HOOK_KEY,
    process.env.NOTE_HOOK_KEY,
  ];
  for (const candidate of candidates) {
    const value = String(candidate ?? "").trim();
    if (value) return value;
  }
  return "";
}

function readEnvFile(filePath) {
  const map = {};
  if (!existsSync(filePath)) return map;
  const text = readFileSync(filePath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

function ensureBuilt() {
  const coreDist = resolve(ROOT, "packages/mcp-core/dist/index.js");
  const notesDist = resolve(ROOT, "packages/tools-notes/dist/index.js");
  const serverDist = resolve(ROOT, "apps/server/dist/server/index.js");
  if (existsSync(coreDist) && existsSync(notesDist) && existsSync(serverDist)) {
    return;
  }
  console.log("[open-mcp setup] Building workspace packages...");
  const pnpmBin = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const res = spawnSync(pnpmBin, ["build"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    throw new Error(`pnpm build exited with status ${res.status ?? 1}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const interactive = !opts.nonInteractive && process.stdin.isTTY && !opts.label;
  let rl = null;
  if (interactive) {
    rl = createInterface({ input: process.stdin, output: process.stdout });
  }

  try {
    const ask = async (question, fallback) => {
      if (!rl) return fallback;
      const ans = (await rl.question(`${question} [${fallback}]: `)).trim();
      return ans || fallback;
    };

    const envPath = opts.envFile ? resolve(ROOT, opts.envFile) : resolve(ROOT, ".env");
    const envExists = existsSync(envPath);
    const existingEnv = envExists ? readEnvFile(envPath) : {};
    const envPortOverride = typeof process.env.PORT === "string" ? process.env.PORT.trim() : "";
    const askedPort = opts.port
      ? opts.port
      : interactive
        ? await ask("Server port", envPortOverride || existingEnv.PORT || String(DEFAULT_SETUP_PORT))
        : "";
    const requestedPort =
      askedPort || envPortOverride || existingEnv.PORT || String(DEFAULT_SETUP_PORT);
    const explicitPort =
      Boolean(opts.port) ||
      Boolean(envPortOverride) ||
      envExists ||
      (interactive && Boolean(askedPort) && askedPort !== String(DEFAULT_SETUP_PORT));
    const bindHost =
      (typeof process.env.HOST === "string" && process.env.HOST.trim()) ||
      existingEnv.HOST ||
      DEFAULT_SETUP_HOST;

    const resolvedPort = await resolveSetupPort({
      requestedPort,
      explicit: explicitPort,
      host: bindHost,
    });
    const port = String(resolvedPort.port);
    if (resolvedPort.fallback) {
      console.log(
        `[open-mcp setup] Default port ${resolvedPort.requestedPort} is already in use on ${resolvedPort.host}; using free port ${resolvedPort.port} instead.`,
      );
    } else {
      console.log(`[open-mcp setup] Using port ${resolvedPort.port} on ${resolvedPort.host}.`);
    }

    const defaultBaseUrl = `http://localhost:${port}`;
    const askedBaseUrl = opts.baseUrl || (await ask("Reachable base URL (LAN/Tailscale/localhost)", defaultBaseUrl));
    const baseUrl = (
      resolvedPort.fallback && !opts.baseUrl
        ? rewriteBaseUrlPort(askedBaseUrl, resolvedPort.requestedPort, resolvedPort.port) || defaultBaseUrl
        : askedBaseUrl
    ).replace(/\/+$/, "");
    const label = opts.label || (await ask("Initial API key label (agent/client name)", "default-agent"));
    const owner = opts.owner || (interactive ? await ask("Directory owner name", "Owner") : "Owner");
    const ownerHandle = opts.ownerHandle || "";
    const bot = opts.bot || (interactive ? await ask("Onboard a bot now? Name (Enter to skip)", "") : "");
    const botHandle = opts.botHandle || "";
    const botRole = opts.botRole || (interactive && bot ? await ask("Bot role (optional)", "") : "");
    const botWebhook = opts.botWebhook || (interactive && bot ? await ask("Bot webhook URL (optional)", "") : "");
    const botSecret = opts.botSecret || (interactive && bot ? await ask("Bot webhook Bearer secret (optional)", "") : "");
    const group = opts.group || (interactive ? await ask("Optional assignment group (Enter to skip)", "") : "");
    const dataDir = opts.dataDir || ".open-mcp-data";

    // 1. Create .env if missing (never overwrite an existing .env)
    let createdEnv = false;
    if (!envExists) {
      mkdirSync(dirname(envPath), { recursive: true });
      const examplePath = resolve(ROOT, ".env.example");
      let content = existsSync(examplePath) ? readFileSync(examplePath, "utf8").replace(/\r\n/g, "\n") : "";
      const hookKey = existingHookKey() || randomBytes(32).toString("hex"); // 64 hex chars

      const setVar = (src, key, value) => {
        const re = new RegExp(`^#?\\s*${key}=.*$`, "m");
        if (re.test(src)) return src.replace(re, `${key}=${value}`);
        return `${src.trimEnd()}\n${key}=${value}\n`;
      };

      content = setVar(content, "PORT", port);
      content = setVar(content, "HOST", "127.0.0.1");
      content = setVar(content, "OPEN_MCP_BASE_URL", baseUrl);
      content = setVar(content, "PGLITE_DATA_DIR", dataDir);
      content = setVar(content, "OPEN_MCP_HOOK_KEY", hookKey);
      if (isServeBaseUrl(baseUrl)) {
        content = setVar(content, "OPEN_MCP_TRUST_PROXY", "1");
      }

      writeFileSync(envPath, content, { encoding: "utf8", mode: 0o600 });
      try { chmodSync(envPath, 0o600); } catch { /* Windows may ignore POSIX modes. */ }
      createdEnv = true;
      console.log(`[open-mcp setup] Created ${envPath} with generated 64-char OPEN_MCP_HOOK_KEY.`);
      console.log("[open-mcp setup] Store OPEN_MCP_HOOK_KEY separately from backups, for example in a password manager. Backups cannot be decrypted without it.");
      console.log("[open-mcp setup] Scheduled encrypted backups default to daily. Run pnpm run backup for an on-demand snapshot. Set OPEN_MCP_BACKUP_MIRROR_DIR to copy them to a second directory.");
      console.log("[open-mcp setup] Setup does not write ADMIN_PASSWORD. Set a UI password from a local Board request, or use pnpm run admin:setup-code from a phone. The setup code is used up only when that password is saved.");
    } else {
      console.log(`[open-mcp setup] Using existing env file: ${envPath} (not overwritten).`);
      const existing = readEnvFile(envPath);
      if (!existing.OPEN_MCP_HOOK_KEY) {
        const hookKey = existingHookKey(existing) || randomBytes(32).toString("hex");
        const current = readFileSync(envPath, "utf8");
        writeFileSync(envPath, `${current.trimEnd()}\nOPEN_MCP_HOOK_KEY=${hookKey}\n`, { encoding: "utf8", mode: 0o600 });
        try { chmodSync(envPath, 0o600); } catch { /* Windows may ignore POSIX modes. */ }
        console.log(`[open-mcp setup] Added OPEN_MCP_HOOK_KEY to ${envPath}.`);
        console.log("[open-mcp setup] Store OPEN_MCP_HOOK_KEY separately from backups, for example in a password manager. Backups cannot be decrypted without it.");
      console.log("[open-mcp setup] Scheduled encrypted backups default to daily. Run pnpm run backup for an on-demand snapshot. Set OPEN_MCP_BACKUP_MIRROR_DIR to copy them to a second directory.");
      }
      try { chmodSync(envPath, 0o600); } catch { /* Windows may ignore POSIX modes. */ }
    }

    let fileEnv = readEnvFile(envPath);
    const fileBaseUrl = fileEnv.OPEN_MCP_BASE_URL || fileEnv.OPEN_MCP_PUBLIC_URL || "";
    const effectiveBaseUrl = (
      opts.baseUrl ||
      (createdEnv ? baseUrl : fileBaseUrl) ||
      baseUrl
    ).replace(/\/+$/, "");
    if (isServeBaseUrl(effectiveBaseUrl) && fileEnv.OPEN_MCP_TRUST_PROXY !== "1") {
      const current = readFileSync(envPath, "utf8");
      const next = /^#?\s*OPEN_MCP_TRUST_PROXY=.*$/m.test(current)
        ? current.replace(/^#?\s*OPEN_MCP_TRUST_PROXY=.*$/m, "OPEN_MCP_TRUST_PROXY=1")
        : `${current.trimEnd()}\nOPEN_MCP_TRUST_PROXY=1\n`;
      writeFileSync(envPath, next, { encoding: "utf8", mode: 0o600 });
      fileEnv = readEnvFile(envPath);
      console.log("[open-mcp setup] Set OPEN_MCP_TRUST_PROXY=1 because the base URL is a Tailscale Serve host. Serve connects from loopback and sets X-Forwarded-For and Tailscale-User-Login.");
    }
    const effectiveServerName = process.env.OPEN_MCP_SERVER_NAME || fileEnv.OPEN_MCP_SERVER_NAME || "open-mcp";
    const effectiveDbUrl = process.env.DATABASE_URL || fileEnv.DATABASE_URL || "";
    const effectiveDataDir = opts.dataDir || process.env.PGLITE_DATA_DIR || fileEnv.PGLITE_DATA_DIR || ".open-mcp-data";
    const resolvedDataDir =
      effectiveDataDir === "memory://"
        ? "memory://"
        : isAbsolute(effectiveDataDir)
          ? effectiveDataDir
          : resolve(ROOT, "apps/server", effectiveDataDir);
    const effectiveHookKey = existingHookKey(fileEnv) || undefined;

    // 2. Ensure workspace is built
    ensureBuilt();

    // 3. Load compiled packages, run migrations, seed optional group, mint omcp_ key
    const coreMod = await import(pathToFileURL(resolve(ROOT, "packages/mcp-core/dist/index.js")).href);
    const notesMod = await import(pathToFileURL(resolve(ROOT, "packages/tools-notes/dist/index.js")).href);

    if (!effectiveDbUrl && resolvedDataDir !== "memory://") {
      mkdirSync(resolvedDataDir, { recursive: true });
    }

    const db = await coreMod.createDbClient({
      databaseUrl: effectiveDbUrl || undefined,
      pgliteDataDir: resolvedDataDir,
    });

    let notesStore = null;
    try {
      const stateDir = coreMod.resolveStateDir({
        databaseUrl: effectiveDbUrl || undefined,
        pgliteDataDir: resolvedDataDir,
      });
      await coreMod.prepareDatabase({
        db,
        migrations: [...coreMod.CORE_MIGRATIONS, ...notesMod.NOTES_MIGRATIONS],
        stateDir,
        backupDir: coreMod.backupDir(stateDir),
        hookKey: effectiveHookKey,
        mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR || fileEnv.OPEN_MCP_BACKUP_MIRROR_DIR,
      });

      const adminStore = new coreMod.AdminStore(db);
      await coreMod.registerAllowedHostFromUrl(adminStore, effectiveBaseUrl);
      const hadData = await coreMod.boardHasExistingData(db);
      const installKind = await coreMod.ensureInstallMarkers(adminStore, hadData);
      if (installKind === "upgrade") {
        try {
          const host = new URL(effectiveBaseUrl).hostname.toLowerCase();
          if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
            console.log("[open-mcp setup] Upgrade: register the tailnet host with --base-url https://<tailnet-host> (or set OPEN_MCP_BASE_URL) so phones can reach Board and Host checks can turn on.");
          }
        } catch {
          console.log("[open-mcp setup] Upgrade: register the tailnet host with --base-url https://<tailnet-host>.");
        }
      }
      const openAdmin = ["1", "true", "yes", "on"].includes(
        String(process.env.OPEN_MCP_INSECURE_OPEN_ADMIN || fileEnv.OPEN_MCP_INSECURE_OPEN_ADMIN || "").trim().toLowerCase(),
      ) && !(await adminStore.isOpenAdminDisabled());

      notesStore = new notesMod.NotesStore(db, { hookSecret: effectiveHookKey });
      const ownerMember = await notesStore.ensureOwnerMember({
        name: owner.trim() || "Owner",
        handle: ownerHandle.trim() || undefined,
        role: "Owner",
      });

      let createdBot = null;
      if (bot.trim()) {
        createdBot = await notesStore.createMember({
          name: bot.trim(),
          handle: botHandle.trim() || undefined,
          kind: "bot",
          role: botRole.trim() || undefined,
          webhookUrl: botWebhook.trim() || undefined,
          webhookSecret: botSecret.trim() || undefined,
          upsert: true,
          internal: true,
        });
      }

      let createdGroup = null;
      if (group.trim()) {
        const existing = await notesStore.findGroup(group.trim());
        if (existing) {
          createdGroup = { name: existing.name, status: "existing" };
        } else {
          const g = await notesStore.createGroup({ name: group.trim() });
          createdGroup = { name: g.name, status: "created" };
        }
      }

      const shouldMintKey = !openAdmin || Boolean(opts.label.trim());
      let key = null;
      let token = "";
      if (shouldMintKey) {
        const keyStore = new coreMod.ApiKeyStore(db);
        const bindTarget = createdBot?.handle || label.trim();
        const boundMember = bindTarget ? await notesStore.findMember(bindTarget) : null;
        const minted = await keyStore.createKey({
          label: label.trim() || "default-agent",
          note: "Minted via pnpm run setup",
          createdBy: "setup-cli",
          memberId: boundMember?.id ?? null,
        });
        key = minted.key;
        token = minted.token;
      }

      const mcpUrl = `${effectiveBaseUrl}/mcp`;
      const snippet = JSON.stringify(
        {
          mcpServers: {
            [effectiveServerName]: {
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${token || "omcp_YOUR_API_KEY"}`,
              },
            },
          },
        },
        null,
        2,
      );

      console.log("\n============================================================");
      console.log("  open-mcp setup complete");
      console.log("============================================================");
      console.log(`Database driver : ${db.driver}${db.driver === "pglite" ? ` (${resolvedDataDir})` : ""}`);
      console.log(`Env file        : ${envPath}${createdEnv ? " (created)" : " (existing)"}`);
      console.log(`Directory owner : ${ownerMember.name} (@${ownerMember.handle})`);
      if (createdBot) {
        console.log(`Directory bot   : ${createdBot.name} (@${createdBot.handle})${createdBot.webhookUrl ? " · webhook set" : ""}`);
      }
      if (createdGroup) {
        console.log(`Assignment group: ${createdGroup.name} (${createdGroup.status})`);
      }
      console.log("Next            : onboard bots in Directory, then assign records with caller / assigned_to.");
      console.log("Webhooks        : optional HMAC signing secrets, label subscriptions, global hook filters such as -watchdog, delivery ids, and a persistent retry queue.");
      console.log("LAN HTTP        : off by default. OPEN_MCP_ALLOW_LAN_HTTP only governs plain HTTP; HTTPS to private/loopback is allowed.");
      console.log("Grandfathering  : stored LAN HTTP targets keep working after LAN HTTP is turned off until revoked.");
      console.log("Board UI        : Light/Dark/System theme, live SSE refresh, due dates, and parent/subtask links.");
      console.log(`Server port     : ${fileEnv.PORT || port}`);
      console.log(`Health check    : ${effectiveBaseUrl}/api/health`);
      console.log(`MCP endpoint    : ${mcpUrl}`);
      console.log(`Install kind    : ${installKind}`);
      console.log(`Data directory  : ${resolvedDataDir}`);
      console.log("Admin CLIs      : pnpm run admin:reset-first-run, admin:hosts, admin:recover, and admin:setup-code use this same directory from any working directory. Relative PGLITE_DATA_DIR values resolve against apps/server.");
      console.log("Bind default    : HOST=127.0.0.1 (set HOST=0.0.0.0 for LAN/Docker).");
      console.log("Admin UI        : set a UI password from a local request. Phone setup uses pnpm run admin:setup-code. Recovery is pnpm run admin:recover. Setup does not write ADMIN_PASSWORD. Agents use the omcp_ API key on /mcp.");
      if (openAdmin) {
        console.log("Open admin      : OPEN_MCP_INSECURE_OPEN_ADMIN is set. First run can set the password. Setup does not mint a key unless --label is passed.");
      }
      console.log(`Allowed host    : registered ${effectiveBaseUrl} for Board, plus loopback and host.docker.internal.`);
      console.log("Spaces          : existing data lives in the default Space (spc_default). The v2 screens can add more Spaces.");
      console.log("Trust proxy     : set OPEN_MCP_TRUST_PROXY=1 for Tailscale Serve. Forwarded client headers are trusted only when that flag is on and the socket peer is loopback.");
      if (key) {
        console.log(`API key label   : ${key.label}`);
        console.log(`API key (once)  : ${token}`);
      } else {
        console.log("API key         : not minted. First run or Connect can create one.");
      }
      console.log("\nCopy-paste MCP client config:");
      console.log(snippet);
      console.log("\nStart the server:");
      console.log("  pnpm start        # production build");
      console.log("  pnpm dev          # watch mode");
      console.log("============================================================\n");
    } finally {
      await notesStore.close?.();
      await db.close();
    }
  } finally {
    if (rl) rl.close();
  }
}

main().catch((err) => {
  console.error("[open-mcp setup] Error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
