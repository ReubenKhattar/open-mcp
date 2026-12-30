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
- Exposes Board MCP tools (currently **60**) over Streamable HTTP JSON-RPC at `/mcp` (protocol `2025-03-26` and `2024-11-05`, optional SSE, CORS).
- Supports **labeled `omcp_` Bearer API keys** (recommended for agent-to-agent & automated setups) and **OAuth 2.1 + PKCE** discovery.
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
The Node server binds `127.0.0.1` by default and prints the actual bound host and port. Set `HOST=0.0.0.0` only when LAN or container access is required. `ADMIN_PASSWORD` is required for the Board UI and admin API on every bind, including loopback. Agents use an `omcp_` API key on `/mcp`, not the admin password.

Useful `pnpm run setup` flags: `--owner <name>`, `--owner-handle <handle>`, `--bot <name>`, `--bot-handle <handle>`, `--bot-role <role>`, `--bot-webhook <url>`, `--bot-secret <value>`, `--label <name>`, `--group <name>` (optional), `--port <port>`, `--base-url <url>`, `--data-dir <path>`, `--env-file <path>`, `--non-interactive`.

What `pnpm run setup` does automatically:
1. Creates `.env` from `.env.example` with a fresh 64-hex-character `OPEN_MCP_HOOK_KEY` and a random `ADMIN_PASSWORD` (never overwrites an existing secret). If an existing `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. If an existing `.env` has no admin secret, setup appends a generated `ADMIN_PASSWORD`. The password is printed once and stored in `.env`. `OPEN_MCP_HOOK_KEY` is required. Store it separately from backups, for example in a password manager. Setup also creates the install id and `revoked-keys.json`. A pre-migration backup is skipped when the database is empty. If the database freshness check fails, startup stops before migration instead of treating the error as an empty database.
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
  For persistent auto-start on Windows, use **Task Scheduler** (trigger at startup, action `node.exe` with `apps\server\dist\server\index.js` and working directory `apps\server`), **NSSM**, or `pm2 start pnpm --name open-mcp -- start`.

### Option B — Docker / Docker Compose (Universal Fallback: Windows Docker Desktop, macOS, Linux, NAS)
```bash
cd open-mcp
cp .env.example .env
# Generate a 64-hex-char hook encryption key and append it to .env:
node -e "console.log('OPEN_MCP_HOOK_KEY=' + require('crypto').randomBytes(32).toString('hex'))" >> .env
# Required: admin stays locked without ADMIN_PASSWORD, Docker binds 0.0.0.0, and OPEN_MCP_HOOK_KEY is required.
node -e "console.log('ADMIN_PASSWORD=' + require('crypto').randomBytes(18).toString('base64url'))" >> .env
docker compose up -d --build
```
(On Windows PowerShell, use `Copy-Item .env.example .env` and `Add-Content` for the generated `OPEN_MCP_HOOK_KEY` and `ADMIN_PASSWORD` values.)

Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. First boot seeds the Directory owner. Then mint an API key and onboard bots in the Web UI.

---

## Step 3: Expose Internally (LAN / Tailscale / Reverse Proxy)
If other machines or cloud agents need to reach this server:
1. Determine the reachable URL (e.g. `http://192.168.1.50:3000`, `https://board.tailnet.ts.net`, or your reverse proxy URL).
2. Set `OPEN_MCP_BASE_URL=<reachable-url>` in `.env` (or pass `--base-url <reachable-url>` to `pnpm run setup`) and restart the server. `OPEN_MCP_PUBLIC_URL` is the alias. This ensures OAuth 2.1 metadata and the Web UI's copy-paste MCP snippets use the real reachable URL.
3. Set `HOST=0.0.0.0` in `.env` so the process listens beyond loopback, then restart.
4. Set `ADMIN_PASSWORD=<strong-secret>` in `.env` if setup did not already generate one. Admin routes stay locked when no admin secret is set, including on loopback. `OPEN_MCP_INSECURE_OPEN_ADMIN=1` reopens admin without a password and is unsafe. Leave `OPEN_MCP_TRUST_PROXY` off unless a trusted reverse proxy sets `X-Forwarded-For`. During an admin lockout, login stays 429 even with the correct password. An existing session cookie or valid `ADMIN_TOKEN` keeps working and is the recovery path. MCP `/mcp` always requires an `omcp_` key, `MCP_TOKEN`, or OAuth 2.1 access token.

Client endpoints:
- Same machine: `http://127.0.0.1:<port>/mcp`
- Container on that machine: `http://host.docker.internal:<port>/mcp`
- Phone or another device: reachable base URL + `/mcp`

Admin REST calls may send `X-Open-MCP-Space` with the Space id or slug. A missing header uses the default Space until the v2 screens land. An `omcp_` key uses its own Space. A key or `MCP_TOKEN` that names a different Space receives `-32004` `Not found.`

---

## Step 4: Verify Health & MCP Connectivity

**macOS / Linux (Bash):**
```bash
# 1. Health check
curl -sf http://localhost:3000/api/health

# 2. MCP initialize (Authorization required)
curl -sf -X POST http://localhost:3000/mcp \
  -H "content-type: application/json" \
  -H "authorization: Bearer <YOUR_OMCP_KEY>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}'

# 3. Authenticated tools/list (should return 60 tools)
curl -sf -X POST http://localhost:3000/mcp \
  -H "content-type: application/json" \
  -H "authorization: Bearer <YOUR_OMCP_KEY>" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

**Windows (PowerShell):**
```powershell
# 1. Health check
Invoke-RestMethod -Uri "http://localhost:3000/api/health"

# 2. MCP initialize (Authorization required)
Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" `
  -Headers @{ "Content-Type" = "application/json"; "Authorization" = "Bearer <YOUR_OMCP_KEY>" } `
  -Body '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}'

# 3. Authenticated tools/list (should return 60 tools)
$res = Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" `
  -Headers @{ "Content-Type" = "application/json"; "Authorization" = "Bearer <YOUR_OMCP_KEY>" } `
  -Body '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
$res.result.tools.Count
```
(Alternatively, `curl.exe` on Windows 10/11 accepts the same flags as Bash `curl`.)

---

## Step 5: Connect Yourself & Learn the Workflow
Configure your MCP client with:
- **URL:** the endpoint for where the client runs, plus `/mcp`
- **Auth:** `Authorization: Bearer <YOUR_OMCP_KEY>` (or OAuth 2.1 via `/.well-known/oauth-protected-resource`)

Once connected, read **[docs/SKILL.md](./docs/SKILL.md)** to learn the default Board workflow (`list_directory` -> `leave_handoff` with `assigned_to` -> webhook delivery -> `claim` -> `complete`). Do not poll for work when the bot webhook is configured and reachable. If a local runtime may be offline, verify HMAC signatures, drop duplicate `X-Open-MCP-Delivery` ids, and use `list_changes` / `GET /api/changes` as the fallback. Pass `actor` / `actor_id` so a member never receives a webhook for their own action. Assignment Groups are optional. Results are limited to the caller's Space.

---

## Admin password and recovery
- Login uses `ADMIN_PASSWORD`. `ADMIN_TOKEN` authorizes admin routes.
- During a lockout, login stays 429 even with the correct password. An existing session cookie or valid `ADMIN_TOKEN` keeps working.
- Argon2 UI hashes, `pnpm run admin:recover`, and setup codes are not shipped yet.

## Spaces and keys
- Default Space: `spc_default`, slug `default`. Add Space stays disabled until the v2 screens land.
- Cross-Space ids return REST 404 `not_found` and MCP `-32004` `Not found.`
- Admin copy: `POST /api/board/:id/copy` with `target_space_id`. The source record stays in the selected Space.
- Read-only scopes, project and label limits, and `expected_version` are not shipped yet.

## Backups, restore, corrupt denylist, and rollback
- Encrypted backups need `OPEN_MCP_HOOK_KEY`. Store that key separately from backups, for example in a password manager. Optional mirror: `OPEN_MCP_BACKUP_MIRROR_DIR`.
- Restore with the server stopped: `pnpm run restore -- --file <backup> --yes`.
- If `revoked-keys.json` is corrupt or unreadable, Board refuses to start and refuses to mint a new install id. Stop the server. Move the corrupt file aside, for example to `revoked-keys.json.corrupt`. Then run CLI restore. With no readable local list, restore takes the disaster path and does not mint a new install id over the bad file. Pass `--keep-keys-inactive` or `--revoke-all-restored-keys` when no trusted mirror is available.
- If a corrupt denylist blocks the mirror flush after the server is already up, Board stays up, logs the error, and Settings shows the denylist warning.
- If the database freshness check fails, startup stops before migration. The error is not treated as an empty database.
- Rollback: `pnpm run restore -- --file <pre-migration backup> --yes --rollback-pre-v2`. The preflight requires `ADMIN_PASSWORD` or `ADMIN_TOKEN` and requires `OPEN_MCP_INSECURE_OPEN_ADMIN` to be unset in every checked location.

## Webhooks
Signed webhooks send `X-Open-MCP-Timestamp` and `X-Open-MCP-Signature`. HMAC signing secrets are optional. `X-Open-MCP-Signature-Previous` is not shipped yet.

## Upgrade
Pull, restart, and let Board write the pre-migration backup and run each migration in its own transaction. Existing keys, webhooks, and MCP clients keep working. Existing rows and keys land in the default Space. The current UI keeps working because a missing Space header uses `spc_default`.
