# open-mcp

A modular, self-hostable Model Context Protocol (MCP) server and collaborative notes/handoffs board. Runs locally with zero database setup (embedded PGlite) and scales to PostgreSQL in production.

## Prerequisites

Install these on a fresh Windows, macOS, or Linux machine before `pnpm install`:

- **Git**
- **Node.js 20 or newer** (`node -v`)
- **pnpm** (`corepack enable`, or `npm install -g pnpm`)

Docker and Docker Compose are a cross-platform alternative if you prefer containers; see the Docker section below.

## Quickest Setup (or hand this repo to your AI agent)

Want an AI agent to install, host, and connect `open-mcp` for you automatically? Hand it this repository URL and point it to **[AGENTS.md](./AGENTS.md)** — it contains the full autonomous setup guide, plus **[docs/SKILL.md](./docs/SKILL.md)** so any bot immediately knows how to use the board.

Or set it up yourself in three commands:

```bash
pnpm install
pnpm run setup
pnpm start
```

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY`, builds the workspace, runs migrations on embedded PGlite, mints your first `omcp_` API key, and prints ready-to-paste MCP config snippets. The Node server binds `127.0.0.1` by default. If you do not pass `--port` or `PORT` and `3000` is already in use, setup selects a free port and writes it to `.env`. An explicit `--port` or `PORT` that is already taken fails immediately with a collision message. Open `http://127.0.0.1:3000` for the Web UI (starts on the guided **Setup** tab) or connect directly to `http://127.0.0.1:3000/mcp`, using the port printed by setup if it changed. `/mcp` requires a valid `omcp_` Bearer token or OAuth access token.

Non-interactive bootstrap (great for scripts & bots):

```bash
pnpm run setup -- --non-interactive --label my-agent --group Engineering --base-url http://localhost:3000
```

## Features

- **Zero-config local run:** Works immediately on embedded PGlite with no database install. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **First-class Notes & Handoffs module (`@open-mcp/tools-notes`):** 31 MCP tools covering notes, agent handoffs, assignment groups, projects, search, daily notes, trash/restore, and JSON export/import.
- **Dual authentication:** Labeled, individually revocable `omcp_` Bearer API keys (with per-key call audit logs) plus OAuth 2.1 + PKCE discovery and dynamic client registration.
- **Encrypted webhooks:** AES-256-GCM encrypted bearer secrets at rest, supporting both global webhooks and per-assignment-group webhook routing.
- **Responsive Web UI:** Full-width workspace with a collapsible sidebar, dense Board list and Kanban views, record detail drawer, **Queue / Handoffs**, **Groups & Projects**, **API Keys & Connect** (copy-paste snippets for HTTP MCP, Cursor, and Claude Desktop), **Webhooks**, and **Setup**.

## Development

```bash
# Terminal 1: API & MCP server (port 3000)
pnpm dev

# Terminal 2: Vite client dev server (port 5173, proxies API/MCP to 3000)
pnpm --filter @open-mcp/server dev:client
```

## Architecture

```
packages/
  mcp-core/       JSON-RPC /mcp transport, tool registry, DB adapter (PGlite/Postgres),
                  omcp_ API keys, OAuth 2.1 + PKCE, rate limiting, audit log
  tools-notes/    31 notes, handoffs, assignment groups, projects, and webhook tools
apps/
  server/         Hono HTTP server, Vercel adapter, and responsive React 19 Web UI
scripts/
  setup.mjs       Cross-platform interactive & non-interactive bootstrap CLI
docs/
  SKILL.md        Shareable neutral agent skill for using the notes/handoffs board
```

### Adding a New Tool Module

1. Create `packages/tools-<name>` depending on `@open-mcp/core`.
2. Export a module factory using `defineToolModule({ name, tools })` and any SQL migrations.
3. Register the module in `apps/server/src/server/app.ts` via `registry.register(createYourToolModule(...))`.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the Node server |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to listen on all interfaces (LAN/Docker). Non-loopback binds require `ADMIN_PASSWORD` or `ADMIN_TOKEN`. |
| `OPEN_MCP_SERVER_NAME` | `open-mcp` | Server name shown in MCP `initialize` and Web UI |
| `OPEN_MCP_APP_NAME` | `Board` | Primary display name shown in the Web UI wordmark (`open-mcp · <name>`) |
| `OPEN_MCP_BASE_URL` | *(inferred)* | Reachable base URL for OAuth metadata and connect snippets (alias: `OPEN_MCP_PUBLIC_URL`) |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string; omit to use embedded PGlite |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Local directory for PGlite storage |
| `MCP_TOKEN` | *(unset)* | Optional static bearer token for single-token MCP access |
| `OPEN_MCP_HOOK_KEY` | *(generated by setup)* | Secret (>= 16 chars) for AES-256-GCM webhook bearer encryption |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global webhook URL for note change events |
| `ADMIN_PASSWORD` / `ADMIN_TOKEN` | *(unset)* | Web UI & admin API protection. Optional on loopback; required when `HOST` is not `127.0.0.1`, `::1`, or `localhost`. |
| `DEFAULT_PROJECT` | `Inbox` | Default project name when omitted |
| `ALLOW_QUERY_TOKEN` | `false` | Set to `true` to allow `?token=` auth on `/mcp` |

## Running on Windows (PowerShell)

`open-mcp` is cross-platform (Node.js 20+ on Windows, macOS, and Linux):

```powershell
pnpm install
pnpm run setup -- --non-interactive --label my-agent --group Engineering
Start-Process pnpm -ArgumentList "start" -WindowStyle Hidden
Invoke-RestMethod -Uri "http://localhost:3000/api/health"
```

## Docker (Universal Fallback — Windows Docker Desktop, macOS, Linux, NAS)

```bash
cp .env.example .env
# Set ADMIN_PASSWORD in .env — required because the container binds 0.0.0.0
docker compose up -d --build
```

## Deploying to Vercel

1. Import this repository in Vercel and set `DATABASE_URL` (e.g. Neon or Supabase Postgres), `OPEN_MCP_HOOK_KEY`, and `ADMIN_PASSWORD`.
2. Vercel uses `vercel.json` to build the workspace, serve the React UI from `apps/server/dist/client`, and route `/mcp`, `/api/*`, `/oauth/*`, and `/.well-known/*` to the serverless handler.

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
