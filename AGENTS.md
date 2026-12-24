# AGENTS.md — Autonomous Setup Guide for AI Agents

If a user handed you this repository URL and asked you to set up and host `open-mcp` internally, follow this guide step by step.

## What `open-mcp` Is
A standalone, self-hostable Model Context Protocol (MCP) server and collaborative notes/handoffs board:
- Exposes **31 MCP tools** over Streamable HTTP JSON-RPC at `/mcp` (protocol `2025-03-26` and `2024-11-05`, optional SSE, CORS).
- Supports **labeled `omcp_` Bearer API keys** (recommended for agent-to-agent & automated setups) and **OAuth 2.1 + PKCE** discovery.
- Runs with **zero external database** locally via embedded PGlite, or switches to PostgreSQL automatically when `DATABASE_URL` is set.
- Works cross-platform on **Linux, macOS, and Windows**, or anywhere via **Docker**.

## Naming & Aliases
The canonical display name for this tool inside `open-mcp` is **Board** (shown as `open-mcp · Board` in the Web UI and configurable via `OPEN_MCP_APP_NAME`). All of the following user terms refer to this exact same shared board and MCP toolset:
`board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`.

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
pnpm run setup -- --non-interactive --label <your-agent-name> --group <starter-group> --port 3000
pnpm start
```
The Node server binds `127.0.0.1` by default and prints the actual bound host and port. Set `HOST=0.0.0.0` only when LAN or container access is required, and set `ADMIN_PASSWORD` whenever `HOST` is not loopback.

Useful `pnpm run setup` flags: `--label <name>`, `--group <name>`, `--port <port>`, `--base-url <url>`, `--data-dir <path>`, `--env-file <path>`, `--non-interactive`.

What `pnpm run setup` does automatically:
1. Creates `.env` from `.env.example` with a fresh 64-hex-character `OPEN_MCP_HOOK_KEY` (never overwrites an existing `.env`).
2. Builds all workspace packages (`pnpm build`).
3. Runs database migrations on PGlite (or `DATABASE_URL` if set).
4. Creates the optional starter assignment group and mints a labeled `omcp_` API key.
5. Prints the `/mcp` URL, one-time API key, and ready-to-paste MCP client JSON snippet.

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
# Required: Docker binds 0.0.0.0 inside the container.
node -e "console.log('ADMIN_PASSWORD=' + require('crypto').randomBytes(18).toString('base64url'))" >> .env
docker compose up -d --build
```
(On Windows PowerShell, use `Copy-Item .env.example .env` and `Add-Content` for the generated `OPEN_MCP_HOOK_KEY` and `ADMIN_PASSWORD` values.)

Then mint an API key via HTTP (or in the Web UI's **Setup** tab at `http://localhost:3000`):
```bash
curl -s -X POST http://localhost:3000/api/keys \
  -H "content-type: application/json" \
  -d '{"label":"my-agent","note":"Initial agent key"}'
```

---

## Step 3: Expose Internally (LAN / Tailscale / Reverse Proxy)
If other machines or cloud agents need to reach this server:
1. Determine the reachable URL (e.g. `http://192.168.1.50:3000`, `https://open-mcp.tailnet.ts.net`, or your reverse proxy URL).
2. Set `OPEN_MCP_BASE_URL=<reachable-url>` in `.env` (or pass `--base-url <reachable-url>` to `pnpm run setup`) and restart the server. This ensures OAuth 2.1 metadata and the Web UI's copy-paste MCP snippets use the real reachable URL.
3. Set `HOST=0.0.0.0` in `.env` so the process listens beyond loopback, then restart.
4. Set `ADMIN_PASSWORD=<strong-secret>` in `.env`. Non-loopback binds refuse to start without `ADMIN_PASSWORD` or `ADMIN_TOKEN`. This protects the Web UI and `/api/*` management endpoints. MCP `/mcp` always requires an `omcp_` key or OAuth 2.1 access token.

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

# 3. Authenticated tools/list (should return 31 tools)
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

# 3. Authenticated tools/list (should return 31 tools)
$res = Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" `
  -Headers @{ "Content-Type" = "application/json"; "Authorization" = "Bearer <YOUR_OMCP_KEY>" } `
  -Body '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
$res.result.tools.Count
```
(Alternatively, `curl.exe` on Windows 10/11 accepts the same flags as Bash `curl`.)

---

## Step 5: Connect Yourself & Learn the Workflow
Configure your MCP client with:
- **URL:** `<OPEN_MCP_BASE_URL>/mcp`
- **Auth:** `Authorization: Bearer <YOUR_OMCP_KEY>` (or OAuth 2.1 via `/.well-known/oauth-protected-resource`)

Once connected, read **[docs/SKILL.md](./docs/SKILL.md)** to learn the standard Board workflow (`list_groups` -> `pickup` -> `claim` -> `complete`).
