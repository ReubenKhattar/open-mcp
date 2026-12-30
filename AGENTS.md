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
- Exposes Board MCP tools (currently **64**) over Streamable HTTP JSON-RPC at `/mcp` (protocol `2025-03-26` and `2024-11-05`, optional SSE, CORS).
- Supports **labeled `omcp_` Bearer API keys** (recommended for agent-to-agent & automated setups) and **OAuth 2.1 + PKCE** discovery.
- Rotating a key creates a replacement with the same label, Space, and scopes. The rotate response includes `oldKeyStillActive: true`, the old key id and prefix, and the message "old key still active, revoke it when clients are switched". The old secret is never returned. Revoking the old key denylists it immediately.
- Runs with **zero external database** locally via embedded PGlite, or switches to PostgreSQL automatically when `DATABASE_URL` is set.
- Stores Board data in Spaces. The default Space is `spc_default`. Space-scoped admin REST calls require `X-Open-MCP-Space`. A missing header returns `space_required`. Every REST record payload includes `spaceId` and `spaceSlug` on get, list, create, update, PATCH, reopen, trash, restore, copy, and bulk responses. `/api/events` record events include `spaceId` and `spaceSlug`. MCP record tools print the same Space fields. `MCP_TOKEN` is bound to `OPEN_MCP_MCP_TOKEN_SPACE`. Admin copy is `POST /api/board/:id/copy` with `target_space_id`; the source record stays in the selected Space.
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
The Node server binds `127.0.0.1` by default and prints the actual bound host and port. Set `HOST=0.0.0.0` only when LAN or container access is required. The Board UI uses a server-side session after login. `ADMIN_PASSWORD` is the fallback login secret when no UI password hash is stored. A UI password set from the phone takes precedence. `ADMIN_TOKEN` is a machine credential and is not accepted on the login form. Agents use an `omcp_` API key on `/mcp`, not the admin password.

Useful `pnpm run setup` flags: `--owner <name>`, `--owner-handle <handle>`, `--bot <name>`, `--bot-handle <handle>`, `--bot-role <role>`, `--bot-webhook <url>`, `--bot-secret <value>`, `--label <name>`, `--group <name>` (optional), `--port <port>`, `--base-url <url>`, `--data-dir <path>`, `--env-file <path>`, `--non-interactive`.

What `pnpm run setup` does automatically:
1. Creates `.env` from `.env.example` with a fresh 64-hex-character `OPEN_MCP_HOOK_KEY` (never overwrites an existing secret). If an existing `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. Setup never writes `ADMIN_PASSWORD`. Set a UI password from a local Board request, or use `pnpm run admin:setup-code`. `OPEN_MCP_HOOK_KEY` is required. Store it separately from backups, for example in a password manager. Setup also creates the install id and `revoked-keys.json`. Setup writes `install_kind=fresh` only when the database was empty, and `upgrade` when the marker is missing and the database already had data. When `OPEN_MCP_INSECURE_OPEN_ADMIN=1`, setup does not mint an API key unless `--label` is passed. A pre-migration backup is skipped when the database is empty. After start, Board keeps scheduled encrypted backups. Take an on-demand backup with `pnpm run backup`, and restore one from Setup or `pnpm run restore`. When the server is running, `pnpm run backup` uses `OPEN_MCP_BASE_URL`, then `PORT`, then port 3000.
2. Builds all workspace packages (`pnpm build`).
3. Runs database migrations on PGlite (or `DATABASE_URL` if set).
4. Seeds the human Directory owner (`kind: user`) and optionally onboards a bot with webhook URL/secret in one step.
5. Creates an optional assignment group only when `--group` is passed, then mints a labeled `omcp_` API key.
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

First boot seeds the Directory owner. Then mint an API key and onboard bots in the Web UI **Setup** / **Directory** views (or via HTTP):
```bash
curl -s -X POST http://localhost:3000/api/keys \
  -H "content-type: application/json" \
  -d '{"label":"alfred","note":"Initial agent key"}'

curl -s -X POST http://localhost:3000/api/directory \
  -H "content-type: application/json" \
  -d '{"name":"Alfred","handle":"alfred","kind":"bot","role":"Chief of Staff","webhookUrl":"https://example.com/hooks/alfred","webhookSecret":"<secret>"}'
```

---

## Step 3: Expose Internally (LAN / Tailscale / Reverse Proxy)
If other machines or cloud agents need to reach this server:
1. Determine the reachable URL (e.g. `http://192.168.1.50:3000`, `https://board.tailnet.ts.net`, or your reverse proxy URL).
2. Set `OPEN_MCP_BASE_URL=<reachable-url>` in `.env` (or pass `--base-url <reachable-url>` to `pnpm run setup`) and restart the server. This ensures OAuth 2.1 metadata and the Web UI's copy-paste MCP snippets use the real reachable URL.
3. Set `HOST=0.0.0.0` in `.env` so the process listens beyond loopback, then restart.
4. Set a UI password from a local Board request. A phone on the tailnet uses `pnpm run admin:setup-code` while the Board is locked. Pass `--base-url` so setup registers that host on the allowlist. On upgrade, if no Public URL or tailnet host is registered, Host checks stay off and the server logs a warning until you register one. During that pending upgrade exception, a non-loopback Host still requires an `https` Origin; loopback may stay on `http`. A bare non-loopback host in `OPEN_MCP_ALLOWED_HOSTS` is treated as HTTPS for the `Secure` cookie. `host.docker.internal` is allowed for containers. Register a host as a hostname or `host:port`, with `http` or `https` only. Board refuses a registration that would change the scheme of the host serving the current request, because that lockout would also block the write that undoes it. If a bad host list is already stored, stop the server and run `pnpm run admin:hosts -- --reset`, or start once with `OPEN_MCP_RESET_ALLOWED_HOSTS=1`. Both recovery paths clear persisted allowed hosts and the saved Public URL. `OPEN_MCP_BASE_URL` still applies after restart. Admin routes stay locked when no password, token, or UI hash is set, including on loopback, because Docker and reverse proxies can still reach the port. `OPEN_MCP_INSECURE_OPEN_ADMIN=1` opens admin without a password only until a password is saved; saving a password sets `open_admin_disabled` and recovery does not turn open admin back on. Set `OPEN_MCP_TRUST_PROXY=1` for Tailscale Serve. Forwarded headers, including `X-Forwarded-Host`, are trusted only when that flag is on and the socket peer is loopback. Browser `Origin` must match the registered scheme, host, and port, with default ports normalized. A setup code is used up only when the password is saved. Restore keeps the current `install_kind` and never clears `open_admin_disabled`. `Tailscale-User-Login` wins over `X-Forwarded-For`. Existing Serve installs need the flag set. Login and setup-code failures use separate buckets. A valid session cookie plus an invalid machine header returns 401. During an admin lockout, login stays 429 even with the correct password. An existing session cookie or valid `ADMIN_TOKEN` keeps working. Stop the server, then run `pnpm run admin:recover` to clear the UI hash and sign out every session. On Windows PowerShell, stop the `node`/`pnpm` process first because PGlite locks the data directory. MCP `/mcp` always requires an `omcp_` key or OAuth 2.1 access token. Agents do not use the admin password.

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

# 3. Authenticated tools/list (should return 71 tools)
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

# 3. Authenticated tools/list (should return 71 tools)
$res = Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" `
  -Headers @{ "Content-Type" = "application/json"; "Authorization" = "Bearer <YOUR_OMCP_KEY>" } `
  -Body '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
$res.result.tools.Count
```
(Alternatively, `curl.exe` on Windows 10/11 accepts the same flags as Bash `curl`.)

---

## Step 5: Connect Yourself & Learn the Workflow
A fresh Board opens first run in the Web UI. Set the admin password, confirm the owner, timezone, and Spaces, add a bot if needed, create a labeled `omcp_` key, copy the secret once, paste the client snippet, and run the connection test. Resume continues at the first incomplete step stored on the server. Restart first run from Settings starts the guide again and keeps existing members and keys.

Configure your MCP client with:
- **URL:** `<OPEN_MCP_BASE_URL>/mcp`
- **Auth:** `Authorization: Bearer <YOUR_OMCP_KEY>` or `X-API-Key: <YOUR_OMCP_KEY>` on both `/mcp` and REST (or OAuth 2.1 via `/.well-known/oauth-protected-resource`). Both headers use the same key scope and role rules.

Once connected, read **[docs/SKILL.md](./docs/SKILL.md)** to learn the default Board workflow (`list_directory` -> `leave_handoff` with `assigned_to` -> webhook delivery -> `claim` -> `complete`). MCP update tools require `expected_version` from the last read. `list_directory`, `list_groups`, `list_projects`, and `list_global_webhooks` include `version`. A missing value returns JSON-RPC `-32602` `Version required.` A stale value returns JSON-RPC `-32009`; reload the record and retry. Claim by title may omit `expected_version`. REST clients send `If-Match: "<version>"` or a bare integer `If-Match: <version>`. Weak tags, `*`, lists, surrounding whitespace, and other values return 400 `invalid_if_match`. Upserting an existing Directory member through `POST /api/directory` or `create_directory_member` also requires the current version. Member, group, and webhook deletes and group roster changes require the current version on REST and MCP. Existing bots that still omit `expected_version` receive the conflict error instead of overwriting a newer write. Do not poll for work when the bot webhook is configured and reachable. If a local runtime may be offline, verify HMAC signatures, drop duplicate `X-Open-MCP-Delivery` ids, and use `list_changes` / `GET /api/changes` as the fallback. A new member, group, or global webhook generates an HMAC secret by default. A cleared signing secret stays cleared on later edits. Setting a webhook URL again turns the hook back on unless the caller sets `webhookEnabled` to false. Signed payloads include `space_id`, the Space slug, and `record_url`. During the 24-hour rotation overlap, receivers may verify either `X-Open-MCP-Signature` or `X-Open-MCP-Signature-Previous`. Pass `actor` / `actor_id` so a member never receives a webhook for their own action. A bound `omcp_` key may not pass an actor other than its own member; that override returns `actor_override_forbidden`. Only admin credentials can override the actor. Assignment Groups are optional. A global firehose with no label filters still receives every record in its Space; use includes such as `for:alfred` or excludes such as `-watchdog` to narrow it. `OPEN_MCP_WEBHOOK_URL` receives default Space events only. LAN HTTP stays off by default; already-stored private HTTP targets remain grandfathered until `revoke_grandfathered_lan_http` or `OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP=true`. HTTPS to private or loopback addresses is allowed because TLS binds identity; `OPEN_MCP_ALLOW_LAN_HTTP` only governs plain HTTP. Remove a Directory user or bot with the UI Remove button, `DELETE /api/directory/:id`, or destructive MCP `delete_directory_member` after `preview_delete_directory_member`.
