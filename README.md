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

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY` and a random `ADMIN_PASSWORD`, builds the workspace, runs migrations on embedded PGlite, seeds the Directory owner, optionally onboards a bot, mints your first `omcp_` API key, and prints ready-to-paste MCP config snippets. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. The admin password is printed once and stored in `.env`. Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Restore a backup with `pnpm run restore -- --file <backup> --yes` while the server is stopped. If `revoked-keys.json` is corrupt, move that file aside and run the same restore. CLI restore then takes the disaster path and does not mint a new install id over the bad file. Agents use the `omcp_` API key on `/mcp`, not the admin password. Assignment Groups are optional. If you do not pass `--port` or `PORT` and `3000` is already in use, setup selects a free port and writes it to `.env`. An explicit `--port` or `PORT` that is already taken fails immediately with a collision message.

Non-interactive bootstrap:

```bash
pnpm run setup -- --non-interactive --owner "Roob" --bot "Alfred" --bot-role "Chief of Staff" --label alfred --port 3000
```

## Features

- **Zero-config local run:** Works immediately on embedded PGlite with no database install. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **Board module (`@open-mcp/tools-notes`):** 60 MCP tools covering Directory users/bots, notes, handoffs, optional assignment groups and rosters, projects, activity timeline, signed webhook delivery queue, label routing, changed-since polling, parent/subtask and dependency links, due dates/SLAs, search, daily notes, trash/restore, and JSON export/import.
- **Spaces:** Board stores records, members, groups, projects, hooks, keys, deliveries, and OAuth tokens in a Space. The default Space is id `spc_default`, name `Default`, slug `default`. Handles, project slugs, and group slugs are unique inside one Space.
- **Directory + webhook-first routing:** Onboard a user or bot in one step. Records default to **Caller**, **Assigned To**, and optional **Watch List**. The acting member never receives their own webhook.
- **Reliable webhook queue:** Deliveries are persisted before send. Failures retry with exponential backoff and jitter, then become dead. Delivery is **at-least-once**. Receivers should drop duplicate `X-Open-MCP-Delivery` ids.
- **Webhook Delivery Log:** Every delivery is recorded with status (`pending` / `retrying` / `delivered` / `dead`), attempt count, next attempt time, last error, delivery id, and event id. Replay a single delivery or all failed deliveries for a target.
- **Optional Assignment Groups:** Shared queues remain available, with Directory member rosters and **My Groups' Work**. 1-to-1 bot/human handoffs do not require a fake one-person group.
- **Encrypted webhooks:** AES-256-GCM encrypted Bearer and HMAC signing secrets at rest. Directory member webhooks are the default delivery path. The global webhook remains an optional firehose for the default Space. Includes such as `for:alfred` limit it to matching records; excludes such as `-watchdog` skip those records and win over includes.
- **Changed-since polling:** `GET /api/changes` and MCP `list_changes` return records after an opaque sequence cursor, filterable by assignee, label, and group.
- **Encrypted backups:** Full snapshots are AES-256-GCM encrypted with a key derived from `OPEN_MCP_HOOK_KEY`. Public JSON exports stay redacted.
- **Dual authentication:** Labeled, individually revocable `omcp_` Bearer API keys plus OAuth 2.1 + PKCE. Each key and each OAuth token is bound to one Space.
- **Responsive Web UI:** Full-width workspace with Light / Dark / System theme, live SSE refresh, Acting as, Assigned to Me / Opened by Me / My Groups' Work / Unassigned, Directory + Delivery Log, Board list and Kanban, record detail, Groups & Projects, API Keys & Connect, and Setup.

## Spaces and `X-Open-MCP-Space`

Admin REST calls that are Space-scoped may send the Space in the request header `X-Open-MCP-Space`. The value is the Space id or the Space slug (`spc_default` or `default`). Responses use the Space id. Until the v2 screens land, a missing header uses the default Space. That default-Space adapter keeps the current UI working. Add Space stays disabled: `POST /api/spaces` returns 403 `{ "error": "Add Space stays disabled until the v2 screens land.", "code": "add_space_disabled" }`.

An unknown Space header, or `X-Open-MCP-Space: board` on a non-audit route, returns HTTP 404 `{ "error": "not_found", "code": "not_found" }`.

An `omcp_` key is bound to one Space. Every `/mcp` tool called with that key uses that Space. A key may pass `space` only when it matches its own Space. A different `space`, or an id from another Space, returns MCP `-32004` `Not found.` REST returns 404 `{ "error": "not_found", "code": "not_found" }`. The body does not say the id exists elsewhere.

`MCP_TOKEN`, when set, is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`. A different `space` argument returns `-32004`. Unsetting `MCP_TOKEN` disables it. OAuth consent names the Space and binds the issued token to that Space.

Admin copy moves a record into another Space: `POST /api/board/:id/copy` with the source Space in `X-Open-MCP-Space` and `target_space_id` in the body. The copy gets a new id in the target Space's Inbox and keeps title, body, kind, status, priority, and due date. The source record stays in the selected Space.

Lists, search, counts, SSE, and the overdue sweep filter by Space. The environment firehose `OPEN_MCP_WEBHOOK_URL` receives events from the default Space only.

## Key and Space errors

| Case | REST | MCP |
| --- | --- | --- |
| Missing or unknown `omcp_` key, `MCP_TOKEN`, or OAuth token | 401 | 401 |
| Id in another Space, unknown Space, or a key that names another Space | 404 `{ "error": "not_found", "code": "not_found" }` | `-32004` `Not found.` |
| Add Space while the v2 screens are not shipped | 403 `add_space_disabled` | not an MCP tool |

Read-only key scopes, project and label restrictions, `expected_version`, and 409 conflicts are not shipped yet.

## Admin password and sessions

The Web UI and admin API require `ADMIN_PASSWORD` or `ADMIN_TOKEN`. If both are unset, admin routes stay locked, including on loopback. Setup generates `ADMIN_PASSWORD` when it is missing. Agents use an `omcp_` API key on `/mcp`, not the admin password.

`ADMIN_TOKEN` authorizes admin routes. Login uses `ADMIN_PASSWORD`. The session cookie `omcp_admin` lasts 14 days.

`OPEN_MCP_INSECURE_OPEN_ADMIN=1` reopens admin with no password and is unsafe. Use it only as a last resort.

Login lockout: HTTP 429 with `Retry-After` and `{ "error": "Too many login attempts. Try again later." }`. A correct password during lockout still returns 429. An existing session cookie or a valid `ADMIN_TOKEN` keeps working and is the recovery path. Defaults: 10 failures per address and 30 global per 60 seconds. The address is the socket address unless `OPEN_MCP_TRUST_PROXY=1`.

Argon2 UI password hashes, server-side session rows, `pnpm run admin:recover`, and setup codes are not shipped yet.

## Endpoints per client location

| Where the client runs | Endpoint it should use | Example when the server listens on port 3200 |
| --- | --- | --- |
| Same machine as the server | `http://127.0.0.1:<port>` | `http://127.0.0.1:3200` |
| A container on that machine | `http://host.docker.internal:<port>` | `http://host.docker.internal:3200` |
| A phone or another device | The reachable base URL, typically the tailnet HTTPS URL | `https://board.tailnet.example` |

Set `OPEN_MCP_BASE_URL` or `OPEN_MCP_PUBLIC_URL` to the reachable URL so OAuth metadata and copy-paste MCP snippets use that host. The Connect endpoint chooser and Settings Public URL override are not shipped yet.

## Encrypted backups, hook key, mirror, restore, and rollback

Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Backups cannot be decrypted without it. The key must be at least 16 characters. The development fallback `open-mcp-local-dev-hook-encryption-key` cannot write a full backup. Encryption is AES-256-GCM. The key is HKDF-SHA256 of `OPEN_MCP_HOOK_KEY` with info `open-mcp-backup-v1`. A later rotation can keep the previous key in `OPEN_MCP_HOOK_KEY_PREVIOUS` so older backups still decrypt.

A backup is an encrypted full snapshot. It includes key hashes, webhook secrets, and the revoked-key denylist, still encrypted inside the snapshot. Public exports stay redacted and do not restore key hashes or webhook secrets.

Backup directory: `OPEN_MCP_BACKUP_DIR`, default `backups/` under the state directory. Optional second copy: `OPEN_MCP_BACKUP_MIRROR_DIR`. The denylist mirror file is `revoked-keys.json.enc` under the mirror directory. If a corrupt denylist blocks the mirror flush, the server stays up, logs the error, and Settings shows the denylist warning from `GET /api/settings`.

If the database freshness check fails during startup, Board stops before migration. It does not treat that error as an empty database.

Denylist paths:

- PGlite: `<PGLITE_DATA_DIR>/revoked-keys.json`, default `.open-mcp-data/revoked-keys.json`
- Postgres: `<OPEN_MCP_STATE_DIR>/revoked-keys.json`
- Docker default when `OPEN_MCP_STATE_DIR` is unset: `/data/open-mcp/revoked-keys.json`

CLI restore, with the server stopped:

```bash
pnpm run restore -- --file <backup>
pnpm run restore -- --file <backup> --yes
```

The first command prints a preview. `--yes` applies the restore. Same-install means the local install id matches the backup. Disaster means a fresh install, a mismatched id, a missing or unreadable local list, or a genuinely pre-v2 backup restored onto a different install. A disaster restore with no trusted list refuses unless `--keep-keys-inactive` or `--revoke-all-restored-keys` is passed. Every merge is union-only. A revoked key stays revoked. A pre-Spaces backup rolls the schema back to the pre-Spaces layout.

If `revoked-keys.json` is corrupt or unreadable, Board refuses to start and refuses to mint a new install id. Stop the server. Move the corrupt file aside, for example to `revoked-keys.json.corrupt`. Then run CLI restore. With no readable local list, restore takes the disaster path and does not mint a new install id over the bad file. If the server is already running and a later corrupt denylist only blocks the mirror flush, Board stays up and Settings shows the denylist warning.

Backup schedule, retention UI, and phone upload are not shipped yet.

Rollback to the previous Board version after a successful upgrade:

1. Export or back up with the new version first if those writes must be kept. The pre-migration backup does not contain writes made after the upgrade.
2. Stop the server.
3. Run `pnpm run restore -- --file <pre-migration backup> --yes --rollback-pre-v2`.
4. The command checks that `ADMIN_PASSWORD` or `ADMIN_TOKEN` is set. If neither is set, it aborts and prints: `Set ADMIN_PASSWORD or ADMIN_TOKEN before rollback. The previous version cannot use the v2 UI password.`
5. It then looks for `OPEN_MCP_INSECURE_OPEN_ADMIN` in the current process environment, `.env`, Windows user environment variables, Windows system environment variables, the scheduled task or service environment, and Docker Compose including `env_file`. If the flag is set in a place the command cannot clear, it aborts and prints the matching instruction to unset or remove it, then rerun rollback.
6. Only after those checks pass does restore replace the database with the snapshot, mark denylisted keys revoked in that database, and mark undelivered deliveries `dead` with reason `held_for_replay`.
7. Start the previous Board version only after the preflight passes.

## Webhooks

When a signing secret is set, every delivery includes:

- `X-Open-MCP-Timestamp`: Unix seconds
- `X-Open-MCP-Signature`: `sha256=<hex>` HMAC-SHA256 over `${timestamp}.${rawBody}`
- `X-Open-MCP-Delivery` and `X-Open-MCP-Event-Id`
- `X-Open-MCP-Event`

Reject timestamps older than 5 minutes. HMAC signing secrets are optional. `X-Open-MCP-Signature-Previous` and Space fields on the signed payload are not shipped yet.

LAN HTTP stays off by default. Loopback HTTP is always allowed. Public hosts still require HTTPS. HTTPS to private or loopback addresses is allowed. Already-stored private HTTP targets remain grandfathered until revoked.

## Rate limits, pagination, and time zones

Admin login, OAuth authorize, and invalid admin tokens are rate-limited. Defaults: 10 failures per address and 30 global per 60 seconds. Per-key and per-Space request caps are not shipped yet.

`list_changes` and `GET /api/changes` use an opaque sequence cursor. Cursor pagination of 50 rows on every list is not shipped yet.

Due dates are stored as timestamps. A Board timezone setting and date-only due dates are not shipped yet.

## Default Board workflow

1. Seed or confirm the Directory owner.
2. Onboard each bot with its webhook URL and Bearer secret in Directory.
3. Create records with Caller and Assigned To. Assignment Group is optional.
4. Rely on member webhooks instead of polling. Bind the bot's `omcp_` key to its Directory member, or pass `actor` / `actor_id`, so self-actions do not loop.

## Upgrading

1. Pull the new version and restart. Before the first pre-migration backup, Board creates the install id and seeds the denylist from keys already revoked in the database. Then Board writes the pre-migration backup. Each migration runs in its own transaction. On success the process listens.
2. If a migration fails, that migration rolls back. Earlier successful migrations in this boot stay applied. The process does not listen and exits non-zero. The log names the migration id, the error, and the backup file.
3. Existing rows move into the default Space. The current UI keeps working because a missing `X-Open-MCP-Space` header uses `spc_default`. Add Space stays disabled.
4. Keys, webhooks, HMAC secrets, and MCP clients keep working. Existing keys gain the default Space.
5. Existing installs with no admin secret lock the Board UI and every admin API. Run `pnpm run setup` so it can append `ADMIN_PASSWORD`, then restart. Agents keep using their `omcp_` key.
6. If a later problem appears, use the rollback steps above.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the Node server |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to listen on all interfaces (LAN/Docker). |
| `OPEN_MCP_SERVER_NAME` | `open-mcp` | Server name shown in MCP `initialize` and Web UI |
| `OPEN_MCP_APP_NAME` | `Board` | Primary display name shown in the Web UI wordmark |
| `OPEN_MCP_BASE_URL` | *(inferred)* | Reachable base URL for OAuth metadata and connect snippets. Alias: `OPEN_MCP_PUBLIC_URL` |
| `OPEN_MCP_OWNER_NAME` | `Owner` | Directory owner display name seeded on first boot |
| `OPEN_MCP_OWNER_HANDLE` | *(derived)* | Optional Directory owner handle |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string; omit to use embedded PGlite |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Local directory for PGlite storage |
| `MCP_TOKEN` | *(unset)* | Optional Space-bound MCP bearer. Bound to `OPEN_MCP_MCP_TOKEN_SPACE` |
| `OPEN_MCP_MCP_TOKEN_SPACE` | `spc_default` | Space id bound to `MCP_TOKEN` |
| `OPEN_MCP_HOOK_KEY` | *(required; generated by setup)* | Secret (>= 16 chars) for webhook encryption and encrypted backups. Store it separately from backups, for example in a password manager. Setup reuses an existing environment value, then legacy `NOTE_HOOK_KEY`, before generating a new key. |
| `NOTE_HOOK_KEY` | *(unset)* | Legacy hook-key alias. Setup copies it to `OPEN_MCP_HOOK_KEY` when the new name is missing. |
| `OPEN_MCP_HOOK_KEY_PREVIOUS` | *(unset)* | Previous hook key, only while older backups still need to decrypt |
| `OPEN_MCP_STATE_DIR` | *(data dir or `/data/open-mcp` in Docker)* | Directory for `revoked-keys.json` when using Postgres, and in Docker |
| `OPEN_MCP_BACKUP_DIR` | `backups/` under the state directory | Local encrypted backup directory |
| `OPEN_MCP_BACKUP_MIRROR_DIR` | *(unset)* | Optional second copy of backups and the encrypted denylist |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global firehose webhook URL. Default Space only |
| `OPEN_MCP_WEBHOOK_SIGNING_SECRET` | *(unset)* | Optional HMAC signing secret for the env firehose URL |
| `OPEN_MCP_WEBHOOK_MAX_ATTEMPTS` | `8` | Max delivery attempts before a webhook is marked dead |
| `OPEN_MCP_WEBHOOK_RETRY_MS` | `500` | Base delay for exponential backoff with jitter |
| `OPEN_MCP_WEBHOOK_MAX_AGE_MS` | `86400000` | Max age of a queued delivery before it is marked dead |
| `OPEN_MCP_ALLOW_LAN_HTTP` | `false` | Allow plain HTTP webhook targets on RFC1918, link-local, `.local`, and `host.docker.internal` |
| `OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP` | `false` | Stop delivering to already-stored LAN HTTP targets after LAN HTTP is turned off |
| `ADMIN_PASSWORD` | *(unset)* | Web UI password. Setup generates it when missing. |
| `ADMIN_TOKEN` | *(unset)* | Machine credential for admin routes |
| `OPEN_MCP_INSECURE_OPEN_ADMIN` | *(unset)* | Dangerous last resort. Opens admin with no password. |
| `OPEN_MCP_TRUST_PROXY` | *(unset)* | Set to `1` only behind a trusted reverse proxy |
| `OPEN_MCP_ADMIN_LOGIN_MAX_FAILURES` | `10` | Failed admin password/token attempts allowed per client IP in the window |
| `OPEN_MCP_ADMIN_LOGIN_GLOBAL_MAX_FAILURES` | `30` | Failed admin attempts allowed across all IPs in the window |
| `OPEN_MCP_ADMIN_LOGIN_WINDOW_MS` | `60000` | Window for the per-IP and global admin failure caps |
| `DEFAULT_PROJECT` | `Inbox` | Default project name when omitted |
| `ALLOW_QUERY_TOKEN` | `false` | Set to `true` to allow `?token=` auth on `/mcp` |

## Development

```bash
pnpm dev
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
  restore.mjs     CLI restore and pre-v2 rollback
docs/
  SKILL.md        Shareable Board skill for Directory + assigned_to webhook routing
```

### Adding a New Tool Module

1. Create `packages/tools-<name>` depending on `@open-mcp/core`.
2. Export a module factory using `defineToolModule({ name, tools })` and any SQL migrations.
3. Register the module in `apps/server/src/server/app.ts` via `registry.register(createYourToolModule(...))`.

Keep the new module's public name distinct from `open-mcp` and from Board.

## Connecting a local agent runtime

1. Onboard the runtime in Directory with a webhook URL, optional Bearer secret, and an HMAC signing secret.
2. Verify `X-Open-MCP-Signature`.
3. Drop duplicate `X-Open-MCP-Delivery` ids.
4. Poll `list_changes` or `GET /api/changes` if the runtime was offline. Persist `next_cursor`.
5. The key can only see records in its own Space.

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
