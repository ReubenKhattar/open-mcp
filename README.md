# open-mcp

`open-mcp` is a modular, self-hostable Model Context Protocol (MCP) platform. It is the monorepo and runtime. Local runs need zero database setup (embedded PGlite) and production can switch to PostgreSQL.

## Naming & Architecture

- **`open-mcp`** is the monorepo / modular MCP platform: HTTP JSON-RPC transport, API keys, OAuth 2.1 + PKCE, PGlite/Postgres, and pluggable `@open-mcp/tools-*` modules.
- **Board** is one modular app inside `open-mcp` (`@open-mcp/tools-notes` plus the Web UI). Board is the shared notes, tickets, and handoffs workspace. It is distinct from the repository/platform name.
- Future modules such as `@open-mcp/tools-<name>` sit alongside Board without being renamed to the platform.
- Never refer to an agent, bot, Directory member, or API key as `open-mcp`. Use a person or bot name/handle such as `roob` or `alfred`.
- The Web UI wordmark is `open-mcp · Board` (`OPEN_MCP_SERVER_NAME` · `OPEN_MCP_APP_NAME`).

## Install matrix

| Platform | Prerequisites | Install and start |
| --- | --- | --- |
| Windows | Git, Node.js 20+, pnpm (`corepack enable` or `npm install -g pnpm`) | PowerShell: `pnpm install`, `pnpm run setup`, `pnpm start` |
| macOS | Git, Node.js 20+ (`brew install node@22 git` or nodejs.org), pnpm | `pnpm install`, `pnpm run setup`, `pnpm start` |
| Linux | Git, Node.js 20+ (NodeSource, nvm, or distro packages), pnpm | `pnpm install`, `pnpm run setup`, `pnpm start` |
| Docker | Docker Engine and Docker Compose (Windows Docker Desktop, macOS, Linux, NAS) | Copy `.env.example` to `.env`, set `OPEN_MCP_HOOK_KEY` and `ADMIN_PASSWORD`, then `docker compose up -d --build` |

The Node server binds `127.0.0.1` by default. Set `HOST=0.0.0.0` only when LAN or container access is required. Admin routes stay locked when no admin secret is set, including on loopback.

## Quickest Setup (or hand this repo to your AI agent)

Want an AI agent to install, host, and connect `open-mcp` for you automatically? Hand it this repository URL and point it to **[AGENTS.md](./AGENTS.md)** — it contains the full autonomous setup guide, plus **[docs/SKILL.md](./docs/SKILL.md)** so any bot immediately knows how to use Board.

Or set it up yourself:

```bash
pnpm install
pnpm run setup
pnpm start
```

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY`, builds the workspace, runs migrations on embedded PGlite, seeds the Directory owner, optionally onboards a bot, and prints ready-to-paste MCP config snippets. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`. Setup never writes `ADMIN_PASSWORD`. A fresh install opens first run, where you set the UI password. A phone uses `pnpm run admin:setup-code`. Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Agents use the `omcp_` API key on `/mcp`, not the admin password.

Non-interactive bootstrap:

```bash
pnpm run setup -- --non-interactive --owner "Roob" --bot "Alfred" --bot-role "Chief of Staff" --label alfred --port 3000
```

## Features

- **Zero-config local run:** Embedded PGlite, or PostgreSQL when `DATABASE_URL` is set.
- **71 MCP tools:** 67 Board tools plus admin backup tools `list_backups`, `create_backup`, `restore_backup`, and `delete_backup`.
- **Spaces:** Records, members, groups, projects, labels, hooks, keys, and deliveries are isolated by Space. The default Space is `spc_default` / `default`. Add Space is available.
- **v2 screens:** Work, Members, Connect, and Settings. Backups live under Settings. Phone layouts use a bottom tab bar. The app can be installed as a PWA from the browser.
- **First run:** A fresh install walks through password, owner, timezone, Spaces, bot, key, and client connection. An upgrade skips the wizard.
- **Key scopes:** Keys are read or write and can be limited to projects and labels. A presented `omcp_` credential is never an admin credential.
- **Versions:** REST updates send `If-Match`. MCP updates send `expected_version`.
- **Encrypted backups:** AES-256-GCM snapshots under Settings → Backups, `pnpm run backup`, and CLI restore.

## Board screens

Desktop uses a sidebar. Phone uses a header and a bottom tab bar with Work, Members, Connect, and Settings.

- **Work** (`#/work`): record list and views, record sheet, bulk actions, and manage.
- **Members** (`#/members`): Directory members, groups, and member webhooks.
- **Connect** (`#/connect`): API keys, endpoint chooser, and copy-paste MCP snippets.
- **Settings** (`#/settings`): Spaces, timezone, Public URL, security and sessions, network, delivery, hooks, audit, backups, danger, and about.
- **Backups** (`#/settings/backups`): schedule, retention, create, upload, download, preview, and restore.

Old hashes redirect: `#board` to Work, `#directory` and `#webhooks` to Members, `#keys` to Connect.

Phone layout starts at 820px wide. The PWA manifest, icons, and service worker are served by Board. Install uses the browser or OS install action. There is no separate in-app install button.

Responses send a Content-Security-Policy with `script-src 'self'` and `style-src 'self'`. Inline scripts and inline styles are blocked.

## First run

A fresh install opens `#/first-run`. Steps: set the UI password and confirm `OPEN_MCP_HOOK_KEY`, set the owner, timezone, and Spaces, choose a path, optionally add a bot, mint a one-time `omcp_` key, then copy a client snippet and test the connection. Done opens Work.

An upgrade sets first run to `done` and does not open the wizard. Settings can resume or restart first run. `PATCH /api/first-run` accepts `resume` only as a boolean. A non-boolean value returns 400 `{ "error": "resume must be a boolean.", "code": "invalid_input" }`.

To show first run again on an existing install, stop the server and run:

Windows PowerShell:
```powershell
pnpm run admin:reset-first-run
```

macOS, Linux, or a shell inside Docker:
```bash
pnpm run admin:reset-first-run
```

The command prints the resolved data directory, then `First run reset to step one.`, and says that records, Spaces, members, admin credentials, API keys, webhooks, backups, and the Public URL were not changed. Restart the server and open the Board (sign in first if admin auth is on). The first-run screen opens.

Admin commands resolve the PGlite data directory the same way the server does, regardless of the current working directory. `pnpm start` runs with cwd `apps/server`, so the default directory is `apps/server/.open-mcp-data`. A relative `PGLITE_DATA_DIR` resolves against `apps/server`. An absolute `PGLITE_DATA_DIR` is used as-is. Process environment wins over `.env`. These commands refuse a missing directory or a database with no migrations applied, print the resolved path, and never create a database.

> **Unset `OPEN_MCP_RESET_FIRST_RUN` after use.** The same reset runs at startup when `OPEN_MCP_RESET_FIRST_RUN=1`. The server logs a warning that first run was reset. Leaving the flag set resets first run on every later start.

If an admin password already exists, the password step is skipped. The existing owner, timezone, and Spaces are prefilled. Saving that step updates the existing owner. It does not create a second admin and does not change the password.

## Spaces and `X-Open-MCP-Space`

Space-scoped admin REST calls require `X-Open-MCP-Space` with the Space id or slug. A missing header returns HTTP 400 `{ "error": "Space required.", "code": "space_required" }`. The default-Space adapter is gone. `X-Open-MCP-Space: board` is allowed on `GET /api/audit`. Board reset and board export do not require the header.

An `omcp_` key is bound to one Space and ignores a foreign Space header. A foreign id returns REST 404 `not_found` or MCP `-32004` `Not found.`

Admin MCP calls pass `space`. A missing `space` returns `-32602` `Space required.`

`MCP_TOKEN` is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`. OAuth consent binds the issued token to one Space.

## Key scopes, actor, and errors

Each key has `access` (`read` or `write`), optional `projectIds`, and optional `labelNames`. A presented `omcp_` credential is never an admin credential. An invalid or revoked key returns 401 and does not fall through to open admin.

REST and `/mcp` accept the key as `Authorization: Bearer <omcp_…>` or `X-API-Key: <omcp_…>`. Both headers use the same Space, scope, and role rules.

| Case | REST | MCP |
| --- | --- | --- |
| Missing, unknown, or revoked key | 401 | 401 |
| Read-only key on a write | 403 `scope_read_only` | `-32003` `scope_read_only` |
| Project or label outside the key | 403 `scope_project` or `scope_label` | `-32003` |
| Admin-only action with a key | 403 `admin_required` | `-32003` `admin_required` |
| Bound key acting as another member | 403 `{ "error": "This key cannot act as another member.", "code": "actor_override_forbidden" }` | `-32003` `actor_override_forbidden` |
| Hidden or foreign id | 404 `not_found` | `-32004` `Not found.` |
| Non-string input on checked fields | 400 `invalid_input` | not used |

A bound `omcp_` key acts only as its own Directory member. If the key omits `actor`, `actor_id`, and `actor_handle`, Board uses the bound member. If the key passes any of those fields for a different member, every REST and MCP write that accepts an actor returns `actor_override_forbidden`. Passing the key's own member is allowed. Only an admin session, `ADMIN_TOKEN`, or open admin can act as another member. An unbound key still passes `actor`, `actor_id`, or `actor_handle`.

`add_to_named_note` creates a record when the name has no match. When the name matches a record hidden from the key's scope, it returns Not found. That reveals a hidden title exists. This is accepted behavior.

Non-string values for Space `name` or `slug`, first-run `status`, `step`, `memberId`, or `keyId`, allowed-host `host` or `url`, Public URL, settings `timezone`, and board-reset `confirm` return 400 `invalid_input`.

## Versions and If-Match

REST updates send `If-Match` as a strong quoted ETag `"5"` or a bare integer `5`. Other values return 400 `invalid_if_match`. A missing version returns 428 `version_required`. A mismatch returns 409 `version_conflict` with `current`. A restricted key receives a redacted `current`.

MCP updates require `expected_version`, except claim by title. A missing value returns `-32602` `Version required.` A stale value returns `-32009`.

## Admin password, sessions, audit, and recovery

The UI password is an Argon2id hash when stored, otherwise `ADMIN_PASSWORD`. Sessions are server-side. Settings → Security lists devices and can sign out one session or every session: `GET /api/sessions`, `DELETE /api/sessions/:id`, `DELETE /api/sessions`.

Settings → Audit reads `GET /api/audit`. The default page size is 50. Omit the Space header, or send `X-Open-MCP-Space: board`, for Board-wide rows.

Stop the server, then run `pnpm run admin:recover` to clear the UI hash and sessions. A phone uses `pnpm run admin:setup-code`.

## Public URL, allowed hosts, and http LAN

`PATCH /api/public-url` requires `confirmPublicUrl: true`. If the new URL would change the http/https scheme of the host serving the current request, Board returns 409 `{ "code": "host_scheme_conflict" }` and leaves the current host unchanged.

The UI and `POST /api/allowed-hosts` refuse to register a public host as `http`. `PATCH /api/public-url` also rejects a public `http` Public URL. Loopback and `host.docker.internal` may use `http`, including on `PATCH /api/public-url`.

A non-loopback host can be registered as `http` only from the environment:

- `OPEN_MCP_ALLOWED_HOSTS` with an explicit `http://` entry, for example `http://board.lan:3000`. A bare host name is treated as HTTPS.
- Boot also registers the scheme of `OPEN_MCP_BASE_URL`, then `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. An `http://` LAN URL in those variables registers that host as http.

`OPEN_MCP_ALLOW_LAN_HTTP` governs plain-HTTP webhook targets only. It does not register an http LAN Host or Public URL.

If a scheme lockout happens, stop the server and run `pnpm run admin:hosts -- --reset`, or start once with `OPEN_MCP_RESET_ALLOWED_HOSTS=1`. Both clear persisted allowed hosts and the saved `public_url`. Loopback keeps the scheme the request arrived on, so an http loopback request still works even if a saved Public URL recorded https for that loopback host.

Connect offers Same machine (`http://127.0.0.1:<port>`), Container (`http://host.docker.internal:<port>`), Other devices (Public URL), and Custom.

## Backups and restore

Settings → Backups, `pnpm run backup`, and the admin backup MCP tools write encrypted snapshots. Store `OPEN_MCP_HOOK_KEY` separately from backups. Live restore requires `confirm: true`. Typed errors include `restore_confirm_required`, `backup_decrypt_failed`, and `restore_schema_blocked`. An unexpected failure returns `restore_failed` with no database text.

CLI restore, with the server stopped: `pnpm run restore -- --file <backup> --yes`. If `revoked-keys.json` is corrupt, move it aside and restore. CLI restore then takes the disaster path.

## Webhooks

Signed deliveries include `X-Open-MCP-Timestamp` and `X-Open-MCP-Signature`. During the 24-hour rotation overlap they also include `X-Open-MCP-Signature-Previous`. Payloads include `space_id`, Space `slug`, and `record_url`. `restore.completed` is a Space-level event for unfiltered hooks and exclude-only hooks. Deleting a label turns off hooks that lose their last include or exclude filter.

## Pagination, timezone, and rate limits

Work, activity, deliveries, changes, and audit lists use cursor pagination with a default of 50 rows.

Settings stores one IANA timezone. `OPEN_MCP_TIMEZONE` is the initial value when Settings is empty. Until timezone is confirmed, Settings asks the operator to confirm it.

Admin login and setup-code attempts are rate-limited. Per-key 120/min and per-Space 600/min request caps are not implemented.

## Upgrading

Pull, restart, and let Board migrate. Existing rows stay in the default Space. The v2 screens open on Work. First run does not open on an upgrade. Space-scoped admin calls must send `X-Open-MCP-Space`. Existing keys become read-write on the default Space. Bots that omit `expected_version` receive the version error and should reload and retry. A bound key that passes another member's actor receives `actor_override_forbidden`.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address |
| `OPEN_MCP_BASE_URL` | *(inferred)* | Public URL. Aliases: `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. Boot registers this host and scheme. |
| `OPEN_MCP_ALLOWED_HOSTS` | *(unset)* | Extra allowed hosts. Use an explicit `http://` entry to register a non-loopback host as http. |
| `OPEN_MCP_RESET_ALLOWED_HOSTS` | *(unset)* | Set to `1` for one start to clear persisted hosts and the saved Public URL |
| `OPEN_MCP_RESET_FIRST_RUN` | *(unset)* | Set to `1` for one start to reset first run. **Unset after that start.** |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Embedded database directory. Relative values resolve against `apps/server`. |
| `OPEN_MCP_TIMEZONE` | *(unset)* | Initial IANA timezone when Settings is empty |
| `OPEN_MCP_HOOK_KEY` | *(generated by setup)* | Backup and webhook encryption key |
| `MCP_TOKEN` | *(unset)* | Space-bound MCP bearer |
| `OPEN_MCP_MCP_TOKEN_SPACE` | `spc_default` | Space bound to `MCP_TOKEN` |
| `ADMIN_PASSWORD` | *(unset)* | UI password fallback. Setup does not write it. |
| `ADMIN_TOKEN` | *(unset)* | Machine credential for admin routes |
| `OPEN_MCP_ALLOW_LAN_HTTP` | `false` | Plain-HTTP webhook targets only |
| `OPEN_MCP_TRUST_PROXY` | *(unset)* | Set to `1` for Tailscale Serve |

## Development

```bash
pnpm dev
pnpm --filter @open-mcp/server dev:client
```

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
