# open-mcp

A modular, self-hostable Model Context Protocol (MCP) server and collaborative notes/handoffs board. Runs locally with zero database setup (embedded PGlite) and scales to PostgreSQL in production.

## Features

- **Zero-config local run:** `pnpm install && pnpm build && pnpm start` works immediately on embedded PGlite. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **First-class Notes & Handoffs module (`@open-mcp/tools-notes`):** 31 MCP tools covering notes, agent handoffs, assignment groups, projects, search, daily notes, trash/restore, and JSON export/import.
- **Dual authentication:** Labeled, individually revocable `omcp_` Bearer API keys (with per-key call audit logs) plus OAuth 2.1 + PKCE discovery and dynamic client registration.
- **Encrypted webhooks:** AES-256-GCM encrypted bearer secrets at rest, supporting both global webhooks and per-assignment-group webhook routing.
- **Web UI:** Manage the Board, Assignment Groups & Projects, API Keys (with copy-paste MCP snippets for Grok Bot, Cursor, and Claude Desktop), and Webhooks.

## Quickstart

```bash
pnpm install
pnpm build
pnpm start
```

Open `http://localhost:3000` for the Web UI. The MCP endpoint is live at `http://localhost:3000/mcp`.

For active development:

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
  server/         Hono HTTP server, Vercel adapter, and React 19 Web UI
```

### Adding a New Tool Module

1. Create `packages/tools-<name>` depending on `@open-mcp/core`.
2. Export a module factory using `defineToolModule({ name, tools })` and any SQL migrations.
3. Register the module in `apps/server/src/server/app.ts` via `registry.register(createYourToolModule(...))`.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the Node server |
| `OPEN_MCP_SERVER_NAME` | `open-mcp` | Server name shown in MCP `initialize` and Web UI |
| `OPEN_MCP_PUBLIC_URL` | *(inferred)* | Public base URL for OAuth metadata and connect snippets |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string; omit to use embedded PGlite |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Local directory for PGlite storage |
| `MCP_TOKEN` | *(unset)* | Optional static bearer token for single-token MCP access |
| `OPEN_MCP_HOOK_KEY` | *(dev fallback)* | Secret (>= 16 chars) for AES-256-GCM webhook bearer encryption |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global webhook URL for note change events |
| `ADMIN_PASSWORD` / `ADMIN_TOKEN` | *(unset)* | Optional Web UI & admin API protection (unset = open local dev mode) |
| `DEFAULT_PROJECT` | `Inbox` | Default project name when omitted |
| `ALLOW_QUERY_TOKEN` | `false` | Set to `true` to allow `?token=` auth on `/mcp` |

## Docker

```bash
docker compose up --build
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
