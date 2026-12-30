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
- Exposes **71** MCP tools over Streamable HTTP JSON-RPC at `/mcp`: 67 Board tools plus `list_backups`, `create_backup`, `restore_backup`, and `delete_backup`.
- Supports labeled `omcp_` Bearer API keys and OAuth 2.1 + PKCE. REST and `/mcp` also accept `X-API-Key` with the same scope rules.
- Runs with embedded PGlite, or PostgreSQL when `DATABASE_URL` is set.
- Stores Board data in Spaces. The default Space is `spc_default`. Add Space is available. Space-scoped admin REST calls require `X-Open-MCP-Space`.
- Works on Linux, macOS, Windows, and Docker.
- The Web UI screens are Work, Members, Connect, and Settings. Backups are under Settings. A fresh install opens first run.

---

## Step 1: Check & Install Prerequisites, Then Clone
1. Check `git --version`, `node -v` (must be `v20+`), and `pnpm -v`, or Docker.
2. Install missing Node 20+ and pnpm for the host OS.
3. If Node cannot be installed, use Docker Compose.

| Platform | Path |
| --- | --- |
| Windows | Node + pnpm in PowerShell, or Docker Desktop |
| macOS | Homebrew Node 22 + pnpm, or Docker Desktop |
| Linux | Node 22 + pnpm, or Docker Compose |
| Docker / NAS | `docker compose up -d --build` after `.env` has `OPEN_MCP_HOOK_KEY` and `ADMIN_PASSWORD` |

---

## Step 2: Install, Bootstrap, and Start

```bash
cd open-mcp
pnpm install
pnpm run setup -- --non-interactive --owner "<owner-name>" --bot "<bot-name>" --bot-role "<role>" --label <your-agent-handle> --port 3000
pnpm start
```

Setup writes `OPEN_MCP_HOOK_KEY` and never writes `ADMIN_PASSWORD`. A fresh install opens first run. Set the UI password there, or from a local request. A phone uses `pnpm run admin:setup-code`. Agents use an `omcp_` API key, not the admin password.

If an existing `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY`, then legacy `NOTE_HOOK_KEY`. Store the hook key separately from backups.

Docker:

```bash
cp .env.example .env
# set OPEN_MCP_HOOK_KEY and ADMIN_PASSWORD
docker compose up -d --build
```

---

## Step 3: Expose Internally
1. Set `OPEN_MCP_BASE_URL` to the reachable URL and restart. Aliases: `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`.
2. Set `HOST=0.0.0.0` when LAN or container access is required.
3. Set `OPEN_MCP_TRUST_PROXY=1` for Tailscale Serve.
4. A public host can be registered as `http` only from the environment: an explicit `http://` entry in `OPEN_MCP_ALLOWED_HOSTS`, or an `http://` LAN URL in `OPEN_MCP_BASE_URL` / `OPEN_MCP_PUBLIC_URL` / `PUBLIC_URL`. The UI and API refuse that registration. Loopback and `host.docker.internal` may use `http`, including `PATCH /api/public-url`. `OPEN_MCP_ALLOW_LAN_HTTP` is for webhook targets only.
5. If a Public URL change would flip the current host's scheme, `PATCH /api/public-url` returns 409 `host_scheme_conflict`. Recover by stopping the server and running `pnpm run admin:hosts -- --reset`, or by starting once with `OPEN_MCP_RESET_ALLOWED_HOSTS=1`. Both clear persisted hosts and the saved Public URL. Loopback keeps the scheme the request arrived on.

Client endpoints:
- Same machine: `http://127.0.0.1:<port>/mcp`
- Container: `http://host.docker.internal:<port>/mcp`
- Phone or another device: Public URL + `/mcp`

A presented `omcp_` key that fails returns 401 and never falls through to open admin.

---

## Step 4: Verify
`tools/list` should return 71 tools. `/mcp` accepts `Authorization: Bearer <key>` or `X-API-Key: <key>`.

---

## Step 5: Connect and learn the workflow
Read **[docs/SKILL.md](./docs/SKILL.md)**. MCP updates require `expected_version`. A bound key acts only as its own member. Passing `actor`, `actor_id`, or `actor_handle` for another member returns `actor_override_forbidden`.

## Actor, keys, and versions
- Bound key: acts only as its own member. Another actor returns REST 403 or MCP `-32003` with `actor_override_forbidden`.
- Admin session, `ADMIN_TOKEN`, or open admin may override the actor.
- Unbound key: pass `actor`, `actor_id`, or `actor_handle`.
- `If-Match` accepts `"5"` or bare `5`. Other values return 400 `invalid_if_match`.
- `add_to_named_note` creates on no match and returns Not found on a hidden title match.

## Screens, first run, sessions, and CSP
- Screens: Work, Members, Connect, Settings. Backups are `#/settings/backups`. Phone uses a bottom tab bar. Install the PWA from the browser.
- Fresh install: `#/first-run`. Upgrade skips the wizard.
- Re-run first run on an existing install: stop the server, then `pnpm run admin:reset-first-run` (Windows PowerShell, macOS, Linux, and Docker). Or set `OPEN_MCP_RESET_FIRST_RUN=1` and restart once. **Unset `OPEN_MCP_RESET_FIRST_RUN` after that start.** The server logs a warning while the flag is set. Restart is required. Restart the server and open the Board (sign in first if admin auth is on). The first-run screen opens. The command prints the resolved data directory and `First run reset to step one.` It changes only the first-run row. If an admin password already exists, the password step is skipped and the existing owner is prefilled. Saving does not create a second admin or change the password.
- Admin CLIs (`admin:reset-first-run`, `admin:hosts`, `admin:recover`, `admin:setup-code`) resolve the data directory the same way the server does, from any working directory. Default: `apps/server/.open-mcp-data`. Relative `PGLITE_DATA_DIR` values resolve against `apps/server`. The commands print the resolved path, refuse a missing or unmigrated database, and never create one.
- Sessions: Settings → Security. Audit: Settings → Audit, 50 rows per page.
- CSP blocks inline scripts and inline styles.

## Backups and webhooks
Encrypted backups need `OPEN_MCP_HOOK_KEY`. Unexpected restore failures return `restore_failed`. Signed webhooks include Space fields. `restore.completed` goes to unfiltered and exclude-only hooks.

## Upgrade
Existing rows stay in the default Space. The v2 screens open on Work. First run does not open on an upgrade. Space-scoped admin calls must send `X-Open-MCP-Space`.
