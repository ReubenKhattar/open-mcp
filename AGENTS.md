# AGENTS.md — Autonomous Setup Guide for AI Agents

If a user handed you this repository URL and asked you to set up and host `open-mcp` internally, follow this guide step by step.

## Naming & Architecture

- **`open-mcp`** is the monorepo / modular MCP platform. It is not just the ticketing or Board app.
- **Board** is one modular app inside `open-mcp` (`@open-mcp/tools-notes` + the Web UI). Board is the shared notes, tickets, and handoffs workspace. Keep that name distinct from the repository/platform name.
- Future `@open-mcp/tools-*` modules sit alongside Board. Do not rename those modules, or Board, to `open-mcp`.
- Never refer to an agent, bot, Directory member, or API key as `open-mcp`. Use a person or bot name/handle such as `roob` or `alfred`.
- The canonical Board display name is **Board** (shown as `open-mcp · Board` in the Web UI and configurable via `OPEN_MCP_APP_NAME`). User terms `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, and `queue` all refer to Board.

## What `open-mcp` Is
A standalone, self-hostable Model Context Protocol (MCP) platform:
- Exposes **71** MCP tools over Streamable HTTP JSON-RPC at `/mcp` (protocol `2025-03-26` and `2024-11-05`, optional SSE, CORS): 67 Board tools plus admin backup tools `list_backups`, `create_backup`, `restore_backup`, and `delete_backup`.
- Supports **labeled `omcp_` Bearer API keys** (recommended for agent-to-agent & automated setups) and **OAuth 2.1 + PKCE** discovery.
- Rotating a key creates a replacement with the same label, Space, and scopes. The rotate response includes `oldKeyStillActive: true`. The old secret is never returned.
- Runs with **zero external database** locally via embedded PGlite, or switches to PostgreSQL automatically when `DATABASE_URL` is set.
- Stores Board data in Spaces. The default Space is `spc_default` / `default`. An `omcp_` key is bound to one Space. `MCP_TOKEN` is bound to `OPEN_MCP_MCP_TOKEN_SPACE`.
- Works cross-platform on **Linux, macOS, and Windows**, or anywhere via **Docker**.
- Defaults Board to **Directory users/bots**, **Caller / Assigned To / Watch List**, and **webhook-first routing**. Assignment Groups are optional.

---

## Step 1: Check & Install Prerequisites, Then Clone
Check what is already installed on the target machine first, and **install any missing prerequisite automatically** before cloning or building:
1. Check `git --version`, `node -v` (must be `v20+`), and `pnpm -v` (for **Option A**, fastest), or `docker --version` and `docker compose version` (for **Option B**, universal fallback for Windows Docker Desktop, macOS, Linux, and NAS).
2. If **Option A** tools are missing or Node is older than 20, install them for the host OS (ask the user only if an installer requires an interactive approval/UAC prompt):
   - **Windows (PowerShell):** `winget install -e --id OpenJS.NodeJS.LTS` and `winget install -e --id Git.Git` (restart the shell so `PATH` updates), then `corepack enable` (or `npm install -g pnpm`).
   - **macOS:** `brew install node@22 git` (or download LTS from nodejs.org if Homebrew is unavailable), then `corepack enable` (or `npm install -g pnpm`).
   - **Linux (Debian/Ubuntu):** install Node 22 LTS via NodeSource (`curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git`), or via `nvm`, then `corepack enable` (or `npm install -g pnpm`).
3. If Node cannot be installed or the user prefers containers, fall back to **Option B (Docker + Docker Compose)**.

Install matrix:

| Platform | Path |
| --- | --- |
| Windows | Node + pnpm in PowerShell, or Docker Desktop |
| macOS | Homebrew Node 22 + pnpm, or Docker Desktop |
| Linux | Node 22 + pnpm, or Docker Compose |
| Docker / NAS | `docker compose up -d --build` after `.env` has `OPEN_MCP_HOOK_KEY` and `ADMIN_PASSWORD` |

**If the repository is private:** authenticate first with one of:
- GitHub CLI: `gh repo clone <owner>/open-mcp`
- SSH key: `git clone git@github.com:<owner>/open-mcp.git`
- Fine-grained PAT (read-only Contents permission on the repo), or fetch via a connected GitHub MCP tool.

---

## Step 2: Install, Bootstrap, and Start

### Option A — Fastest Local / LAN Run (Node + Embedded PGlite)
```bash
cd open-mcp
pnpm install
pnpm run setup -- --non-interactive --owner "<owner-name>" --bot "<bot-name>" --bot-role "<role>" --label <your-agent-handle> --port 3000
pnpm start
```
The Node server binds `127.0.0.1` by default and prints the actual bound host and port. Set `HOST=0.0.0.0` only when LAN or container access is required. Setup never writes `ADMIN_PASSWORD`. Set a UI password from a local Board request, or run `pnpm run admin:setup-code` from a phone. Agents use an `omcp_` API key on `/mcp`, not the admin password.

Useful `pnpm run setup` flags: `--owner <name>`, `--owner-handle <handle>`, `--bot <name>`, `--bot-handle <handle>`, `--bot-role <role>`, `--bot-webhook <url>`, `--bot-secret <value>`, `--label <name>`, `--group <name>` (optional), `--port <port>`, `--base-url <url>`, `--data-dir <path>`, `--env-file <path>`, `--non-interactive`.

What `pnpm run setup` does automatically:
1. Creates `.env` from `.env.example` with a fresh 64-hex-character `OPEN_MCP_HOOK_KEY`. If an existing `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`. Setup never writes `ADMIN_PASSWORD`. Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Setup also creates the install id and `revoked-keys.json`. Setup writes `install_kind=fresh` only when the database was empty. When `OPEN_MCP_INSECURE_OPEN_ADMIN=1`, setup does not mint an API key unless `--label` is passed. A pre-migration backup is skipped when the database is empty. If the database freshness check fails, startup stops before migration.
2. Builds all workspace packages (`pnpm build`).
3. Runs database migrations on PGlite (or `DATABASE_URL` if set). Existing rows land in the default Space.
4. Seeds the human Directory owner (`kind: user`) and optionally onboards a bot with webhook URL/secret in one step.
5. Creates an optional assignment group only when `--group` is passed, then mints a labeled `omcp_` API key in the default Space.
6. Prints the `/mcp` URL, one-time API key, and ready-to-paste MCP client JSON snippet.

Do not pass `--bot open-mcp` or `--label open-mcp`. Use the bot's real name/handle.

**Keeping it running in the background:**
- **Linux / macOS (simple fallback when no process manager is installed):**
  ```bash
  nohup pnpm start > open-mcp.log 2>&1 &
  ```
- **Linux (systemd / pm2):** `pm2 start "pnpm start" --name open-mcp` or create a systemd unit running `node apps/server/dist/server/index.js` from `apps/server`.
- **macOS (launchd / pm2):** `pm2 start "pnpm start" --name open-mcp && pm2 save`.
- **Windows (PowerShell):**
  ```powershell
  Start-Process pnpm -ArgumentList "start" -WindowStyle Hidden
  ```

### Option B — Docker / Docker Compose (Universal Fallback: Windows Docker Desktop, macOS, Linux, NAS)
```bash
cd open-mcp
cp .env.example .env
node -e "console.log('OPEN_MCP_HOOK_KEY=' + require('crypto').randomBytes(32).toString('hex'))" >> .env
node -e "console.log('ADMIN_PASSWORD=' + require('crypto').randomBytes(18).toString('base64url'))" >> .env
docker compose up -d --build
```
Compose requires `ADMIN_PASSWORD` because the container binds `0.0.0.0`. Store `OPEN_MCP_HOOK_KEY` separately from backups.

---

## Step 3: Expose Internally (LAN / Tailscale / Reverse Proxy)
If other machines or cloud agents need to reach this server:
1. Determine the reachable URL (e.g. `http://192.168.1.50:3000`, `https://board.tailnet.ts.net`, or your reverse proxy URL).
2. Set `OPEN_MCP_BASE_URL=<reachable-url>` in `.env` (or pass `--base-url <reachable-url>` to `pnpm run setup`) and restart the server. Aliases: `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. Setup registers that host.
3. Set `HOST=0.0.0.0` in `.env` so the process listens beyond loopback, then restart.
4. Set a UI password from a local Board request. A phone uses `pnpm run admin:setup-code`. Set `OPEN_MCP_TRUST_PROXY=1` for Tailscale Serve. During an admin lockout, login stays 429 even with the correct password. An existing session cookie or valid `ADMIN_TOKEN` keeps working. MCP `/mcp` always requires an `omcp_` key, `MCP_TOKEN`, or OAuth 2.1 access token. A presented `omcp_` credential that fails returns 401 and never falls through to open admin.

Client endpoints:
- Same machine: `http://127.0.0.1:<port>/mcp`
- Container on that machine: `http://host.docker.internal:<port>/mcp`
- Phone or another device: Public URL + `/mcp`

Admin REST calls may send `X-Open-MCP-Space`. A missing header uses the default Space until the v2 screens land. An `omcp_` key uses its own Space.

---

## Step 4: Verify Health & MCP Connectivity

**macOS / Linux (Bash):**
```bash
curl -sf http://localhost:3000/api/health
curl -sf -X POST http://localhost:3000/mcp \
  -H "content-type: application/json" \
  -H "authorization: Bearer <YOUR_OMCP_KEY>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}'
curl -sf -X POST http://localhost:3000/mcp \
  -H "content-type: application/json" \
  -H "authorization: Bearer <YOUR_OMCP_KEY>" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```
`tools/list` should return 71 tools.

**Windows (PowerShell):**
```powershell
Invoke-RestMethod -Uri "http://localhost:3000/api/health"
$res = Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" `
  -Headers @{ "Content-Type" = "application/json"; "Authorization" = "Bearer <YOUR_OMCP_KEY>" } `
  -Body '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
$res.result.tools.Count
```

---

## Step 5: Connect Yourself & Learn the Workflow
Configure your MCP client with:
- **URL:** the endpoint for where the client runs, plus `/mcp`
- **Auth:** `Authorization: Bearer <YOUR_OMCP_KEY>` (or OAuth 2.1 via `/.well-known/oauth-protected-resource`)

Once connected, read **[docs/SKILL.md](./docs/SKILL.md)**. MCP update tools require `expected_version`. A missing value returns `-32602` `Version required.` A stale value returns `-32009`. REST clients send `If-Match: "<version>"` or a bare integer `If-Match: <version>`. Other values return 400 `invalid_if_match`. Pass `actor` / `actor_id` so a member never receives a webhook for their own action. Assignment Groups are optional.

---

## Admin password and recovery
- UI password: Argon2id hash if stored, otherwise `ADMIN_PASSWORD`. Setup never writes `ADMIN_PASSWORD`.
- `ADMIN_TOKEN` authorizes admin routes and is not accepted on the login form.
- Forgotten password: stop the server, then `pnpm run admin:recover`. On Windows, stop the Board process first.
- Phone first password: `pnpm run admin:setup-code`, then submit the code to `POST /api/auth/setup-code`.
- A presented `omcp_` key is never an admin credential. An invalid or revoked key returns 401, including when open admin is on.

## Spaces, keys, and versions
- Default Space: `spc_default`, slug `default`. Add Space stays disabled until the v2 screens land.
- Keys have `read` or `write` access and optional project and label limits. REST scope failures are 403 with `scope_read_only`, `scope_project`, `scope_label`, or `admin_required`. MCP uses `-32003`. Cross-Space or out-of-scope ids are 404 / `-32004`.
- `add_to_named_note` creates a record when the name has no match. When the name matches a record hidden from the key's scope, it returns Not found. That reveals a hidden title exists. This is accepted behavior.
- REST updates send `If-Match`. MCP updates send `expected_version`. Conflicts are 409 / `-32009`. Restricted keys receive a redacted `current`.

## Backups, restore, corrupt denylist, and rollback
- Encrypted backups need `OPEN_MCP_HOOK_KEY`. Store that key separately. Optional mirror: `OPEN_MCP_BACKUP_MIRROR_DIR`. On-demand backup: `pnpm run backup`.
- Restore with the server stopped: `pnpm run restore -- --file <backup> --yes`. Live restore requires `confirm: true`.
- Typed restore errors include `restore_confirm_required`, `backup_decrypt_failed`, and `restore_schema_blocked`. An unexpected failure returns `restore_failed` and does not include database text.
- If `revoked-keys.json` is corrupt, move it aside, then restore. CLI restore takes the disaster path.
- Rollback: `pnpm run restore -- --file <pre-migration backup> --yes --rollback-pre-v2`.

## Webhooks
Signed webhooks send `X-Open-MCP-Timestamp` and `X-Open-MCP-Signature`. During the 24-hour rotation overlap they also send `X-Open-MCP-Signature-Previous`. The payload includes `space_id`, Space `slug`, and `record_url`. `restore.completed` is a Space-level event for unfiltered hooks and exclude-only hooks. Deleting a label disables hooks that lose their last include or exclude filter.

## Upgrade
Pull, restart, and let Board write the pre-migration backup and run each migration in its own transaction. Existing keys become read-write on the default Space. Existing bots that omit `expected_version` receive the version error and should reload and retry. The current UI keeps working because a missing Space header uses `spc_default`.
