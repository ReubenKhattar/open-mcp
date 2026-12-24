# open-mcp

`open-mcp` is a modular, self-hostable Model Context Protocol (MCP) platform. It is the monorepo and runtime — not just the ticketing/board app. Local runs need zero database setup (embedded PGlite) and production can switch to PostgreSQL.

## Naming & Architecture

- **`open-mcp`** is the monorepo / modular MCP platform: HTTP JSON-RPC transport, API keys, OAuth 2.1 + PKCE, PGlite/Postgres, and pluggable `@open-mcp/tools-*` modules.
- **Board** is one modular app inside `open-mcp` (`@open-mcp/tools-notes` plus the Web UI). Board is the shared notes, tickets, and handoffs workspace. It is distinct from the repository/platform name.
- Future modules such as `@open-mcp/tools-<name>` sit alongside Board without being renamed to the platform.
- Never refer to an agent, bot, Directory member, or API key as `open-mcp`. Use a person or bot name/handle such as `roob` or `alfred`.
- The Web UI wordmark is `open-mcp · Board` (`OPEN_MCP_SERVER_NAME` · `OPEN_MCP_APP_NAME`).

## Prerequisites

Install these on a fresh Windows, macOS, or Linux machine before `pnpm install`:

- **Git**
- **Node.js 20 or newer** (`node -v`)
- **pnpm** (`corepack enable`, or `npm install -g pnpm`)

Docker and Docker Compose are a cross-platform alternative if you prefer containers; see the Docker section below.

## Quickest Setup (or hand this repo to your AI agent)

Want an AI agent to install, host, and connect `open-mcp` for you automatically? Hand it this repository URL and point it to **[AGENTS.md](./AGENTS.md)** — it contains the full autonomous setup guide, plus **[docs/SKILL.md](./docs/SKILL.md)** so any bot immediately knows how to use Board.

Or set it up yourself in three commands:

```bash
pnpm install
pnpm run setup
pnpm start
```

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY`, builds the workspace, runs migrations on embedded PGlite, seeds the Directory owner, optionally onboards a bot, mints your first `omcp_` API key, and prints ready-to-paste MCP config snippets. Assignment Groups are optional. The Node server binds `127.0.0.1` by default. If you do not pass `--port` or `PORT` and `3000` is already in use, setup selects a free port and writes it to `.env`. An explicit `--port` or `PORT` that is already taken fails immediately with a collision message. Open `http://127.0.0.1:3000` for the Web UI (first boot walks through Directory owner + bot onboarding) or connect directly to `http://127.0.0.1:3000/mcp`, using the port printed by setup if it changed. `/mcp` requires a valid `omcp_` Bearer token or OAuth access token.

Non-interactive bootstrap (great for scripts & bots):

```bash
pnpm run setup -- --non-interactive --owner "Roob" --bot "Alfred" --bot-role "Chief of Staff" --label alfred --port 3000
```

## Features

- **Zero-config local run:** Works immediately on embedded PGlite with no database install. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **Board module (`@open-mcp/tools-notes`):** 56 MCP tools covering Directory users/bots, notes, handoffs, optional assignment groups and rosters, projects, activity timeline, webhook delivery log, parent/subtask and dependency links, due dates/SLAs, search, daily notes, trash/restore, and JSON export/import.
- **Directory + webhook-first routing:** Onboard a user or bot in one step (name, handle, role, webhook URL, Bearer secret, event preferences). Records default to **Caller**, **Assigned To**, and optional **Watch List**. Create/assign/reassign/reopen notify the assignee and any Assignment Group roster; resolve/close/block/status/comments notify Caller and Watch List. The acting member never receives their own webhook.
- **Webhook Delivery Log:** Every delivery attempt is persisted with status, HTTP code, latency, and error details. Failed 5xx/network deliveries retry with bounded exponential backoff; 4xx client errors are not retried. The Directory view includes a Delivery Log with inline Retry.
- **Optional Assignment Groups:** Shared queues remain available, with Directory member rosters and **My Groups' Work**. 1-to-1 bot/human handoffs do not require a fake one-person group.
- **Dual authentication:** Labeled, individually revocable `omcp_` Bearer API keys (with per-key call audit logs) plus OAuth 2.1 + PKCE discovery and dynamic client registration. Keys can optionally bind to a Directory member so MCP mutations attribute `actor_id` automatically.
- **Encrypted webhooks:** AES-256-GCM encrypted bearer secrets at rest. Directory member webhooks are the default delivery path. The global webhook remains an optional firehose/audit hook. Delivery logs never store Bearer secrets or Authorization headers.
- **Responsive Web UI:** Full-width workspace with Light / Dark / System theme, live SSE refresh, Acting as, Assigned to Me / Opened by Me / My Groups' Work / Unassigned, Directory + Delivery Log, Board list and Kanban with bulk actions, record detail drawer with Activity Timeline, parent/subtasks/dependencies, due dates, Groups & Projects with rosters, API Keys & Connect with member binding, and Setup.

## Default Board workflow

1. Seed or confirm the Directory owner.
2. Onboard each bot with its webhook URL and Bearer secret in Directory (one form).
3. Create records with Caller and Assigned To. Assignment Group is optional.
4. Rely on member webhooks instead of polling. Bind the bot's `omcp_` key to its Directory member, or pass `actor` / `actor_id`, so self-actions do not loop.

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
  tools-notes/    Board module: Directory, notes, handoffs, optional groups, webhook routing
apps/
  server/         Hono HTTP server, Vercel adapter, and responsive React 19 Web UI
scripts/
  setup.mjs       Cross-platform bootstrap: owner seed, optional bot onboarding, API key
docs/
  SKILL.md        Shareable Board skill for Directory + assigned_to webhook routing
```

### Adding a New Tool Module

1. Create `packages/tools-<name>` depending on `@open-mcp/core`.
2. Export a module factory using `defineToolModule({ name, tools })` and any SQL migrations.
3. Register the module in `apps/server/src/server/app.ts` via `registry.register(createYourToolModule(...))`.

Keep the new module's public name distinct from `open-mcp` and from Board.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the Node server |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to listen on all interfaces (LAN/Docker). Non-loopback binds require `ADMIN_PASSWORD` or `ADMIN_TOKEN`. |
| `OPEN_MCP_SERVER_NAME` | `open-mcp` | Server name shown in MCP `initialize` and Web UI |
| `OPEN_MCP_APP_NAME` | `Board` | Primary display name shown in the Web UI wordmark (`open-mcp · <name>`) |
| `OPEN_MCP_BASE_URL` | *(inferred)* | Reachable base URL for OAuth metadata and connect snippets (alias: `OPEN_MCP_PUBLIC_URL`) |
| `OPEN_MCP_OWNER_NAME` | `Owner` | Directory owner display name seeded on first boot |
| `OPEN_MCP_OWNER_HANDLE` | *(derived)* | Optional Directory owner handle |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string; omit to use embedded PGlite |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Local directory for PGlite storage |
| `MCP_TOKEN` | *(unset)* | Optional static bearer token for single-token MCP access |
| `OPEN_MCP_HOOK_KEY` | *(generated by setup)* | Secret (>= 16 chars) for AES-256-GCM webhook bearer encryption |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global firehose webhook URL for record change events |
| `ADMIN_PASSWORD` / `ADMIN_TOKEN` | *(unset)* | Web UI & admin API protection. Optional on loopback; required when `HOST` is not `127.0.0.1`, `::1`, or `localhost`. |
| `DEFAULT_PROJECT` | `Inbox` | Default project name when omitted |
| `ALLOW_QUERY_TOKEN` | `false` | Set to `true` to allow `?token=` auth on `/mcp` |

## Running on Windows (PowerShell)

The platform is cross-platform (Node.js 20+ on Windows, macOS, and Linux):

```powershell
pnpm install
pnpm run setup -- --non-interactive --owner "Roob" --label alfred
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
