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

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY`, builds the workspace, runs migrations on embedded PGlite, seeds the Directory owner, optionally onboards a bot, mints the first `omcp_` API key, and prints ready-to-paste MCP config snippets. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. Setup never writes `ADMIN_PASSWORD`. Set a UI password from a local Board request, or run `pnpm run admin:setup-code` from a phone. Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Take an on-demand encrypted backup with `pnpm run backup`. Restore a backup with `pnpm run restore -- --file <backup> --yes` while the server is stopped. If `revoked-keys.json` is corrupt, move that file aside and run the same restore. CLI restore then takes the disaster path and does not mint a new install id over the bad file. Agents use the `omcp_` API key on `/mcp`, not the admin password. Assignment Groups are optional. If you do not pass `--port` or `PORT` and `3000` is already in use, setup selects a free port and writes it to `.env`. An explicit `--port` or `PORT` that is already taken fails immediately with a collision message.

Non-interactive bootstrap:

```bash
pnpm run setup -- --non-interactive --owner "Roob" --bot "Alfred" --bot-role "Chief of Staff" --label alfred --port 3000
```

## Features

- **Zero-config local run:** Works immediately on embedded PGlite with no database install. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **Board module (`@open-mcp/tools-notes`):** 67 Board MCP tools covering Directory users/bots, notes, handoffs, optional assignment groups and rosters, projects, labels, activity timeline, signed webhook delivery queue, label routing, changed-since polling, parent/subtask and dependency links, due dates/SLAs, search, daily notes, trash/restore, and JSON export/import. Admin backup tools `list_backups`, `create_backup`, `restore_backup`, and `delete_backup` bring the `/mcp` total to **71**.
- **Spaces:** Board stores records, members, groups, projects, labels, hooks, keys, deliveries, and OAuth tokens in a Space. The default Space is id `spc_default`, name `Default`, slug `default`. Handles, project slugs, group slugs, and label names are unique inside one Space.
- **Directory + webhook-first routing:** Onboard a user or bot in one step. Records default to **Caller**, **Assigned To**, and optional **Watch List**. The acting member never receives their own webhook.
- **Reliable webhook queue:** Deliveries are persisted before send. Failures retry with exponential backoff and jitter, then become dead. Delivery is **at-least-once**. Receivers should drop duplicate `X-Open-MCP-Delivery` ids.
- **Encrypted backups:** Full snapshots are AES-256-GCM encrypted with a key derived from `OPEN_MCP_HOOK_KEY`. Public JSON exports stay redacted.
- **Dual authentication:** Labeled, individually revocable `omcp_` Bearer API keys plus OAuth 2.1 + PKCE. Each key and each OAuth token is bound to one Space. Keys can be read-only or limited to projects and labels.

## Spaces and `X-Open-MCP-Space`

Admin REST calls that are Space-scoped may send the Space in the request header `X-Open-MCP-Space`. The value is the Space id or the Space slug (`spc_default` or `default`). Responses use the Space id. Until the v2 screens land, a missing header uses the default Space. That default-Space adapter keeps the current UI working. Add Space stays disabled: `POST /api/spaces` returns 403 `{ "error": "Add Space stays disabled until the v2 screens land.", "code": "add_space_disabled" }`.

An unknown Space header, or `X-Open-MCP-Space: board` on a non-audit route, returns HTTP 404 `{ "error": "not_found", "code": "not_found" }`.

An `omcp_` key is bound to one Space. Every `/mcp` tool called with that key uses that Space. A key may pass `space` only when it matches its own Space. A different `space`, or an id from another Space, returns MCP `-32004` `Not found.` REST returns 404 `{ "error": "not_found", "code": "not_found" }`. The body does not say the id exists elsewhere.

`MCP_TOKEN`, when set, is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`. A different `space` argument returns `-32004`. Unsetting `MCP_TOKEN` disables it. OAuth consent names the Space and binds the issued token to that Space.

Admin MCP calls authenticate with `ADMIN_TOKEN`, or with `ADMIN_PASSWORD` when no UI password hash is stored, and pass the `space` argument. A Space-scoped admin MCP call that omits `space` returns JSON-RPC `-32602` `Space required.`

Admin copy moves a record into another Space: `POST /api/board/:id/copy` with the source Space in `X-Open-MCP-Space` and `target_space_id` in the body. The copy gets a new id in the target Space's Inbox and keeps title, body, kind, status, priority, and due date. The source record stays in the selected Space.

Lists, search, counts, SSE, and the overdue sweep filter by Space. The environment firehose `OPEN_MCP_WEBHOOK_URL` receives events from the default Space only.

## Key scopes and errors

Each key has `access` (`read` or `write`), optional `projectIds`, and optional `labelNames`. An empty project list means every project in the key's Space. An empty label list means every label in the key's Space. Both restrictions apply together when both are set. A restriction whose last project or last label was deleted stays restricted and matches nothing (`restriction_mode=deny_all`). A key cannot be moved to another Space. Rotate copies the old key's Space and scopes onto the new key. The rotate response includes `oldKeyStillActive: true`. The old secret is never returned.

A presented `omcp_` credential is never an admin credential. An invalid or revoked `omcp_` key returns HTTP 401. It does not fall through to open admin, even when `OPEN_MCP_INSECURE_OPEN_ADMIN=1`.

| Case | REST | MCP |
| --- | --- | --- |
| Missing, unknown, or revoked `omcp_` key | 401 | 401 |
| Read-only key on a write | 403 `{ "error": "This key is read-only.", "code": "scope_read_only" }` | `-32003`, same message, `data.code` `scope_read_only` |
| Project outside the key | 403 `scope_project` | `-32003` `scope_project` |
| Label outside the key | 403 `scope_label` | `-32003` `scope_label` |
| Admin-only action with a key | 403 `{ "error": "This action requires admin.", "code": "admin_required" }` | `-32003` `admin_required` |
| Id in another Space, or outside project/label scope | 404 `{ "error": "not_found", "code": "not_found" }` | `-32004` `Not found.` |

A read-only key receives `scope_read_only` before `admin_required`. A restricted key that asks for a record outside its project or label scope receives 404. Export, import, purge, backups, Spaces, password changes, and the audit log are admin-only.

`add_to_named_note` creates a new record when the name has no match. When the name matches a record hidden from the key's scope, it returns Not found and does not create a second record. That Not found response reveals that a hidden title exists. This is accepted behavior.

If a key is bound to a Directory member, mutations use that member as `actor_id` when the caller omits `actor`, `actor_id`, and `actor_handle`. A passed actor still wins on this version.

## Versions, `expected_version`, and If-Match

Editable entities start at version 1 and increase by 1 on every successful write: records, members, groups, projects, labels, hooks, and Spaces. GET responses include `version` and `ETag: "<version>"`.

REST updates send `If-Match`. Accepted values are a strong quoted ETag `"5"` or a bare integer `5`, with no surrounding whitespace. Weak tags (`W/"5"`), `*`, lists, surrounding whitespace, and other values return HTTP 400 `{ "error": "If-Match must be a quoted ETag (\"5\") or a bare integer (5), with no surrounding whitespace.", "code": "invalid_if_match" }`. A missing version returns HTTP 428 `{ "error": "Version required.", "code": "version_required" }`. A mismatch returns HTTP 409 `{ "error": "Version conflict.", "code": "version_conflict", "current": { ... } }`. A restricted key receives a redacted `current`: hidden linked ids and titles are stripped.

MCP update tools require `expected_version`, except claim by title. A missing `expected_version` returns JSON-RPC `-32602` `Version required.` A stale value returns JSON-RPC `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, with `data.current` set to the current entity. Restricted keys receive a redacted `current`. Existing bots that omit `expected_version` receive the conflict, reload, and retry.

Claim is atomic. Claim by record id requires `expected_version`. Claim by title may omit it. The loser receives 409 on REST or `-32009` on MCP. Upserting an existing Directory member, and member, group, and webhook deletes, also require the current version.

## Admin password, sessions, recovery, and setup code

Password sources, in order: the UI hash if one is stored, otherwise `ADMIN_PASSWORD`. The UI hash is Argon2id. `ADMIN_TOKEN` is a separate machine credential for admin routes. It is not accepted on the login form. Setup never writes `ADMIN_PASSWORD`.

Sessions are server-side rows. The cookie `omcp_admin` is HttpOnly, SameSite=Lax, and Path=/. Expiry is 14 days. Setting or changing the password signs out every other session.

A request is local only when the socket remote address is loopback, the `Host` header is a loopback name or address, and the request has none of the forwarded or Tailscale identity headers.

Local recovery: stop the server, then run `pnpm run admin:recover` on the machine that holds the data directory. It clears the UI hash and deletes every session. It does not change `ADMIN_PASSWORD`, and it does not turn open admin back on. On Windows, stop the Board process first because PGlite locks the data directory.

Setup code: `pnpm run admin:setup-code` prints a single-use code. The phone submits it to `POST /api/auth/setup-code`. The code is used up only when the password is saved.

`OPEN_MCP_INSECURE_OPEN_ADMIN=1` opens admin with no password only while open admin has never been disabled and no UI hash and no `ADMIN_PASSWORD` exist. Saving a password sets `open_admin_disabled`. A presented `omcp_` key still cannot use open admin.

Login lockout: HTTP 429 with `Retry-After`. A correct password during lockout still returns 429. An existing session or `ADMIN_TOKEN` still works. A session cookie plus an invalid machine header returns 401. Login and setup-code failures use separate buckets.

Browser mutations require an `Origin` that matches the registered scheme, host, and port. A `Host` outside the allowlist returns 400 `host_not_allowed` once a Public URL or tailnet host is registered. `OPEN_MCP_TRUST_PROXY=1` is required for Tailscale Serve. Forwarded headers are trusted only when that flag is on and the socket peer is loopback. `Tailscale-User-Login` wins over `X-Forwarded-For`.

## Endpoints per client location and Public URL

| Where the client runs | Endpoint it should use | Example when the server listens on port 3200 |
| --- | --- | --- |
| Same machine as the server | `http://127.0.0.1:<port>` | `http://127.0.0.1:3200` |
| A container on that machine | `http://host.docker.internal:<port>` | `http://host.docker.internal:3200` |
| A phone or another device | The Public URL, typically the tailnet HTTPS URL | `https://board.tailnet.example` |

Environment, read at process start: `OPEN_MCP_BASE_URL`, then `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. `pnpm run setup -- --base-url <url>` writes that URL and registers the host. Extra hosts can be listed in `OPEN_MCP_ALLOWED_HOSTS`.

## Encrypted backups, hook key, mirror, restore, and rollback

Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Backups cannot be decrypted without it. The key must be at least 16 characters. Encryption is AES-256-GCM. A later rotation can keep the previous key in `OPEN_MCP_HOOK_KEY_PREVIOUS`.

A backup is an encrypted full snapshot. It includes key hashes, webhook secrets, and the revoked-key denylist. It excludes the admin password hash, session rows, and setup-code rows. Restore keeps the current admin rows, the current `install_kind`, and `open_admin_disabled`.

Backup directory: `OPEN_MCP_BACKUP_DIR`, default `backups/` under the state directory. Optional second copy: `OPEN_MCP_BACKUP_MIRROR_DIR`. Scheduled backups default to daily. Retention defaults: scheduled 14, manual 14, `pre_restore` 7. Setup shows the backup catalog, schedule, retention, upload, and restore. `pnpm run backup` writes an on-demand snapshot. When the server is running, that command calls the backup API.

If the database freshness check fails during startup, Board stops before migration. It does not treat that error as an empty database.

CLI restore, with the server stopped:

```bash
pnpm run restore -- --file <backup>
pnpm run restore -- --file <backup> --yes
```

Live restore requires `confirm: true`. Typed restore errors include `backup_malformed`, `backup_decrypt_failed`, `backup_unsupported_version`, `backup_not_found`, `backup_id_required`, `backup_mirror_timeout`, `restore_confirm_required`, `restore_keys_confirm_required`, `restore_schema_blocked`, `restore_schema_unknown`, and `restore_conflict`. An unexpected restore failure returns REST 400 `{ "error": "restore_failed", "code": "restore_failed" }` or MCP `-32000` `restore_failed`. The response does not include database text.

If `revoked-keys.json` is corrupt or unreadable, Board refuses to start and refuses to mint a new install id. Stop the server. Move the corrupt file aside, for example to `revoked-keys.json.corrupt`. Then run CLI restore. With no readable local list, restore takes the disaster path.

Rollback to the previous Board version:

1. Stop the server.
2. Run `pnpm run restore -- --file <pre-migration backup> --yes --rollback-pre-v2`.
3. The command checks that `ADMIN_PASSWORD` or `ADMIN_TOKEN` is set, and that `OPEN_MCP_INSECURE_OPEN_ADMIN` is unset in every checked location.

## Webhooks

When a signing secret is set, every delivery includes:

- `X-Open-MCP-Timestamp`: Unix seconds
- `X-Open-MCP-Signature`: `sha256=<hex>` HMAC-SHA256 over `${timestamp}.${rawBody}`
- `X-Open-MCP-Delivery` and `X-Open-MCP-Event-Id`
- `X-Open-MCP-Event`

During the 24-hour overlap after HMAC rotation, Board also sends `X-Open-MCP-Signature-Previous`. A new member, group, or global webhook generates an HMAC secret by default.

The signed payload includes `space_id`, the Space `slug`, and `record_url`. Hooks fire only for events in their own Space. Import and restore suppress per-record webhooks and emit one `import.completed` or `restore.completed` event for that Space after commit. `restore.completed` is a Space-level event. It goes to unfiltered hooks and exclude-only hooks such as `-watchdog`. Include-filtered hooks such as `for:alfred` do not receive it. A failed restore emits nothing. `record_url` is empty on those Space-level events.

Deleting a label disables member, group, and global hooks in that Space when the deleted label was their last include or last exclude filter. Queued deliveries for a disabled hook become dead with reason `hook_disabled`.

LAN HTTP stays off by default. Loopback HTTP is always allowed. Public hosts still require HTTPS.

## Rate limits, pagination, and time zones

Admin login, setup-code attempts, OAuth authorize, and invalid admin tokens are rate-limited. Defaults: 10 failures per address and 30 global per 60 seconds. Per-key 120/min and per-Space 600/min caps are not shipped yet.

`list_changes` and `GET /api/changes` use an opaque sequence cursor. Cursor pagination of 50 rows on every Board list is not shipped yet.

Due dates are stored as timestamps. A Board timezone setting is not shipped yet.

## Default Board workflow

1. Seed or confirm the Directory owner.
2. Onboard each bot with its webhook URL and Bearer secret in Directory.
3. Create records with Caller and Assigned To. Assignment Group is optional.
4. Rely on member webhooks instead of polling. Bind the bot's `omcp_` key to its Directory member, or pass `actor` / `actor_id`, so self-actions do not loop.
5. Pass `expected_version` on updates. Reload and retry after a conflict.

## Upgrading

1. Pull the new version and restart. Before the first pre-migration backup, Board creates the install id and seeds the denylist. Each migration runs in its own transaction.
2. Existing rows move into the default Space. The current UI keeps working because a missing `X-Open-MCP-Space` header uses `spc_default`. Add Space stays disabled.
3. Existing keys become read-write on the default Space, with no project or label restriction.
4. Setup never writes `ADMIN_PASSWORD`. If the install has no UI password, `ADMIN_PASSWORD`, or `ADMIN_TOKEN`, the Board UI and admin API stay locked. Set a UI password from a local request, or run `pnpm run admin:setup-code`.
5. Existing bots that omit `expected_version` receive the version error and should reload and retry.
6. If a later problem appears, use the rollback steps above.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the Node server |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to listen on all interfaces (LAN/Docker). |
| `OPEN_MCP_SERVER_NAME` | `open-mcp` | Server name shown in MCP `initialize` and Web UI |
| `OPEN_MCP_APP_NAME` | `Board` | Primary display name shown in the Web UI wordmark |
| `OPEN_MCP_BASE_URL` | *(inferred)* | Public URL. Aliases: `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL` |
| `OPEN_MCP_ALLOWED_HOSTS` | *(unset)* | Extra allowed `Host` values |
| `OPEN_MCP_OWNER_NAME` | `Owner` | Directory owner display name seeded on first boot |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string; omit to use embedded PGlite |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Local directory for PGlite storage |
| `MCP_TOKEN` | *(unset)* | Optional Space-bound MCP bearer |
| `OPEN_MCP_MCP_TOKEN_SPACE` | `spc_default` | Space id bound to `MCP_TOKEN` |
| `OPEN_MCP_HOOK_KEY` | *(required; generated by setup)* | Secret for webhook encryption and encrypted backups. Setup reuses an existing environment value, then legacy `NOTE_HOOK_KEY`. |
| `NOTE_HOOK_KEY` | *(unset)* | Legacy hook-key alias |
| `OPEN_MCP_HOOK_KEY_PREVIOUS` | *(unset)* | Previous hook key, only while older backups still need to decrypt |
| `OPEN_MCP_BACKUP_DIR` | `backups/` under the state directory | Local encrypted backup directory |
| `OPEN_MCP_BACKUP_MIRROR_DIR` | *(unset)* | Optional second copy of backups and the encrypted denylist |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global firehose. Default Space only |
| `ADMIN_PASSWORD` | *(unset)* | UI password fallback when no UI hash is stored. Setup does not write it. |
| `ADMIN_TOKEN` | *(unset)* | Machine credential for admin routes |
| `OPEN_MCP_INSECURE_OPEN_ADMIN` | *(unset)* | Dangerous last resort. A presented `omcp_` key never uses open admin. |
| `OPEN_MCP_TRUST_PROXY` | *(unset)* | Set to `1` for Tailscale Serve or another trusted reverse proxy |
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
  backup.mjs      On-demand encrypted backup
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
2. Verify `X-Open-MCP-Signature`. During rotation, also accept `X-Open-MCP-Signature-Previous`.
3. Drop duplicate `X-Open-MCP-Delivery` ids.
4. Poll `list_changes` or `GET /api/changes` if the runtime was offline. Persist `next_cursor`.
5. Read `space_id` and `record_url` from the payload. `restore.completed` is Space-level and has an empty `record_url`.

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
