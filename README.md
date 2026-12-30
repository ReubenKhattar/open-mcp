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

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY` and a random `ADMIN_PASSWORD`, builds the workspace, runs migrations on embedded PGlite, seeds the Directory owner, optionally onboards a bot, mints your first `omcp_` API key, and prints ready-to-paste MCP config snippets. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the process environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. The admin password is printed once and stored in `.env`. Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Setup writes `install_kind=fresh` only when the database was empty. Restore a backup with `pnpm run restore -- --file <backup> --yes` while the server is stopped. If `revoked-keys.json` is corrupt, move that file aside and run the same restore. CLI restore then takes the disaster path and does not mint a new install id over the bad file. Agents use the `omcp_` API key on `/mcp`, not the admin password. Assignment Groups are optional. If you do not pass `--port` or `PORT` and `3000` is already in use, setup selects a free port and writes it to `.env`. An explicit `--port` or `PORT` that is already taken fails immediately with a collision message.

Non-interactive bootstrap:

```bash
pnpm run setup -- --non-interactive --owner "Roob" --bot "Alfred" --bot-role "Chief of Staff" --label alfred --port 3000
```

## Features

- **Zero-config local run:** Works immediately on embedded PGlite with no database install. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **Board module (`@open-mcp/tools-notes`):** 60 MCP tools covering Directory users/bots, notes, handoffs, optional assignment groups and rosters, projects, activity timeline, signed webhook delivery queue, label routing, changed-since polling, parent/subtask and dependency links, due dates/SLAs, search, daily notes, trash/restore, and JSON export/import. Later Board v2 PRs add admin tools for Spaces, keys, backups, labels, settings, and audit.
- **Spaces:** Each Space holds its own records, members, groups, projects, labels, hooks, keys, and deliveries. The default Space is id `spc_default`, name `Default`, slug `default`. Handles, project slugs, group slugs, and label names are unique inside one Space and may repeat in another.
- **Directory + webhook-first routing:** Onboard a user or bot in one step. Records default to **Caller**, **Assigned To**, and optional **Watch List**. The acting member never receives their own webhook.
- **Reliable webhook queue:** Deliveries are persisted before send. Failures retry with exponential backoff and jitter, then become dead. Delivery is **at-least-once**. Receivers should drop duplicate `X-Open-MCP-Delivery` ids.
- **Encrypted backups:** Full snapshots are AES-256-GCM encrypted with a key derived from `OPEN_MCP_HOOK_KEY`. Public JSON exports stay redacted.
- **Dual authentication:** Labeled, individually revocable `omcp_` Bearer API keys plus OAuth 2.1 + PKCE. Keys bind to one Space and can be read-only or limited to projects and labels.

## Spaces and `X-Open-MCP-Space`

Admin REST calls that are Space-scoped send the Space in the request header `X-Open-MCP-Space`. The value is the Space id or the Space slug (`spc_default` or `default`). Responses and stored rows use the Space id. Those routes do not accept `space` or `space_id` query or body fields. A missing header returns HTTP 400 `{ "error": "Space required.", "code": "space_required" }`.

MCP admin calls authenticate with `ADMIN_TOKEN` and pass the `space` argument. They do not use `X-Open-MCP-Space`. A Space-scoped admin MCP call that omits `space` returns JSON-RPC `-32602`, message `Space required.`, `data.code` `space_required`.

An `omcp_` key is bound to one Space at creation. Every `/mcp` tool and every REST route called with that key uses that Space. The key ignores `X-Open-MCP-Space`. A key that passes a different `space` receives the not-found error. A record, member, or other id that exists in another Space returns HTTP 404 `{ "error": "not_found", "code": "not_found" }` or MCP `-32004` `Not found.` The body does not say the id exists elsewhere.

Board-wide admin routes do not take the Space header: Space list and create, backup list and backup file routes, password, settings, config, sessions, and first run. `X-Open-MCP-Space: board` is allowed only on `GET /api/audit`. `board` is an audit scope, not a Space. Omitting the header on `GET /api/audit` returns rows from every scope.

The Web UI sends the switcher's Space in `X-Open-MCP-Space`. Until the v2 screens ship, the current UI keeps working on the default Space through an adapter that supplies `spc_default` when the old UI sends no Space header. Add Space stays disabled until those screens ship.

Writing into a Space requires `X-Open-MCP-Space` to match that Space. There is no silent cross-Space write. Only an explicit admin copy moves a record into another Space: `POST /api/board/:id/copy` with the source Space in the header and `target_space_id` in the body. The copy gets a new id in the target Space's Inbox and keeps only title, body, kind, status, priority, and due date.

`MCP_TOKEN`, when set, is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`. It behaves like a write key for that Space and cannot pass a different `space`. Unsetting `MCP_TOKEN` disables it. An OAuth access token is bound to one Space when the operator approves consent.

## Key scopes and errors

Each key has `access` (`read` or `write`), optional `projectIds`, and optional `labelNames`. Empty project list means every project in the key's Space. Empty label list means every label in the key's Space. Both restrictions apply together when both are set. A restriction whose last project or last label was deleted stays restricted and matches nothing (`restriction_mode=deny_all`). A key cannot be moved to another Space. Rotate copies the old key's Space and scopes onto the new key.

A restricted key that creates a record must land inside its scope. If the key has exactly one allowed project and the caller omits project, that project is used. If it has several allowed projects and the caller omits project, the create is rejected with `scope_project`. If the key has label restrictions and the caller omits labels, the record receives every restricted label.

| Case | REST | MCP |
| --- | --- | --- |
| Missing or unknown key | 401 `{ "error": "unauthorized" }` | 401 |
| Read-only key on a write | 403 `{ "error": "This key is read-only.", "code": "scope_read_only" }` | `-32003`, same message, `data.code` `scope_read_only` |
| Project outside the key | 403 `scope_project` | `-32003` `scope_project` |
| Label outside the key | 403 `scope_label` | `-32003` `scope_label` |
| Admin-only action with a key | 403 `{ "error": "This action requires admin.", "code": "admin_required" }` | `-32003` `admin_required` |
| Id in another Space, or outside project/label scope | 404 `{ "error": "not_found", "code": "not_found" }` | `-32004` `Not found.` |
| Space-scoped admin call with no Space | 400 `space_required` | `-32602` `space_required` |

A read-only key receives `scope_read_only` before `admin_required`. A restricted key that asks for a record outside its project or label scope receives 404, including on a conflict response. Export, import, purge, backups, Spaces, password changes, and the audit log are admin-only. `pickup`, `briefing`, and `open_tasks` are read tools. `claim` and `complete` are write tools.

## Versions, `expected_version`, and 409

Editable entities start at version 1 and increase by 1 on every successful write: records, members, groups, projects, labels, hooks, and Spaces. GET responses include `version` and `ETag: "<version>"`.

REST updates send `If-Match: "<version>"`. A missing header returns HTTP 428 `{ "error": "Version required.", "code": "version_required" }`. A mismatch returns HTTP 409 `{ "error": "Version conflict.", "code": "version_conflict", "current": { ... } }` with the current entity.

MCP update tools require `expected_version`, except claim by title. A mismatch, and an omitted `expected_version` on an update other than claim-by-title, returns JSON-RPC `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, with `data.current` set to the current entity. Existing bots that omit `expected_version` receive that conflict, reload, and retry. There is no silent last-write window.

Claim is atomic. Claim by record id requires `expected_version`. Claim by title may omit it. The loser receives 409 on REST or `-32009` on MCP, with the current assignee. A second claim by the same actor succeeds and does not change the assignee. The UI conflict actions are Reload, Review diff, and Overwrite. Overwrite is admin UI only. A key cannot overwrite a conflict.

## Admin password, sessions, recovery, and setup code

Password sources, in order: the UI hash if one is stored, otherwise `ADMIN_PASSWORD`. The UI hash is Argon2id. `ADMIN_TOKEN` is a separate machine credential for admin routes. It does not replace the UI password and is not accepted on the login form.

Sessions are server-side rows. The cookie `omcp_admin` is HttpOnly, SameSite=Lax, and Path=/. It sets `Secure` when the allowed origin for that `Host` is HTTPS, including when a TLS-terminating proxy connects to Node over plain HTTP. Expiry is 14 days and is enforced on the server. Setting or changing the password signs out every other session and keeps the current session.

A request is local only when the socket remote address is loopback, the `Host` header is a loopback name or address, and the request has none of the forwarded or Tailscale identity headers. A loopback `Host` alone is not enough.

Local recovery on the machine that holds the data directory: `pnpm run admin:recover`. It clears the UI hash, deletes every session, and writes an audit row. It does not print or change `ADMIN_PASSWORD`, and it does not clear `open_admin_disabled`. After recovery, login uses `ADMIN_PASSWORD` if set. If that variable is unset, the Board stays locked until a password is set from a local request or with a setup code. Recovery does not turn open admin back on.

Setup code: `pnpm run admin:setup-code`, run locally, prints a single-use code that expires after 10 minutes. The phone submits it to `POST /api/auth/setup-code`. Attempts use the same rate limiter as login. A valid code creates a short-lived grant for that browser only. Saving the first password consumes the grant and the code in one transaction.

No UI password hash, no `ADMIN_PASSWORD`, and no `ADMIN_TOKEN`, and insecure mode off: locked page. A local request may set the password on that page. Any other request, including a phone through a tailnet proxy, must enter the setup code before the password form opens.

`OPEN_MCP_INSECURE_OPEN_ADMIN=1` opens admin with no password only while open admin has never been disabled and no UI hash and no `ADMIN_PASSWORD` exist. Saving a password sets `open_admin_disabled` and turns open admin off immediately, even if the environment flag is still set.

Login lockout: HTTP 429 with `Retry-After` and `{ "error": "Too many login attempts. Try again later.", "code": "rate_limited" }`. A correct password during lockout still returns 429. An existing server-side session still works, and `ADMIN_TOKEN` on admin routes still works.

## Endpoints per client location and Public URL

| Where the client runs | Endpoint it should use | Example when the server listens on port 3200 |
| --- | --- | --- |
| Same machine as the server | `http://127.0.0.1:<port>` | `http://127.0.0.1:3200` |
| A container on that machine | `http://host.docker.internal:<port>` | `http://host.docker.internal:3200` |
| A phone or another device | The Public URL, typically the tailnet HTTPS URL | `https://board.tailnet.example` |

Connect shows an endpoint chooser with those three choices, plus Custom. Same machine and Container snippets stay on loopback and `host.docker.internal` even when Public URL is the tailnet name. Other devices uses Public URL. If Public URL is unset, Other devices is unavailable.

Public URL is stored in Settings as `public_url`. Environment, read at process start: `OPEN_MCP_BASE_URL`, then `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. The UI value wins when it is non-empty. Clearing the UI value falls back to the environment. The value must be an absolute `http` or `https` URL with a host, no path other than `/`, no query, no fragment, and no credentials. `http` is accepted only for loopback, or for a private host when LAN HTTP is enabled. A public host must be `https`. Public URL is used for OAuth metadata, webhook `record_url`, and the Other devices snippet. LAN HTTP governs webhook targets. Those are separate checks.

`pnpm run setup -- --base-url <url>` and a Docker first boot that receives `OPEN_MCP_BASE_URL` add that host to the allowed-host list. Extra hosts can be listed in `OPEN_MCP_ALLOWED_HOSTS`. A request whose `Host` is outside the allowlist returns 400 `{ "error": "Host not allowed.", "code": "host_not_allowed" }`.

## Encrypted backups, hook key, mirror, retention, restore, and rollback

Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Backups cannot be decrypted without it. The key must be at least 16 characters. The development fallback `open-mcp-local-dev-hook-encryption-key` cannot write a full backup. Encryption is AES-256-GCM. The key is HKDF-SHA256 of `OPEN_MCP_HOOK_KEY` with info `open-mcp-backup-v1`. A later rotation can keep the previous key in `OPEN_MCP_HOOK_KEY_PREVIOUS` so older backups still decrypt.

A backup is an encrypted full snapshot. It includes key hashes, webhook secrets, and the revoked-key denylist, still encrypted inside the snapshot. It excludes the admin password hash, session rows, `ADMIN_TOKEN`, and `MCP_TOKEN`. Public exports stay redacted and do not restore key hashes or webhook secrets.

Backup directory: `OPEN_MCP_BACKUP_DIR`, default `backups/` under the state directory. Optional second copy: `OPEN_MCP_BACKUP_MIRROR_DIR`. After a successful local write, Board copies the encrypted file there. A mirror failure marks the backup warning and does not delete the local file. The denylist mirror file is `revoked-keys.json.enc` under the mirror directory. If a corrupt denylist blocks the mirror flush, the server stays up, logs the error, and Settings shows the denylist warning from `GET /api/settings`.

If the database freshness check fails during startup, Board stops before migration. It does not treat that error as an empty database.

Retention is per backup type. Scheduled and manual backups keep the newest 14 by default. `pre_restore` backups keep the newest 7. `pre_reset`, `pre_delete`, and `pre_migration` backups are protected and are not removed by retention.

Denylist paths:

- PGlite: `<PGLITE_DATA_DIR>/revoked-keys.json`, default `.open-mcp-data/revoked-keys.json`
- Postgres: `<OPEN_MCP_STATE_DIR>/revoked-keys.json`
- Docker default when `OPEN_MCP_STATE_DIR` is unset: `/data/open-mcp/revoked-keys.json`

CLI restore, with the server stopped:

```bash
pnpm run restore -- --file <backup>
pnpm run restore -- --file <backup> --yes
```

The first command prints a preview. `--yes` applies the restore. Restore replaces the target scope. It does not merge. Same-install means the local install id matches the backup. Disaster means a fresh install, a mismatched id, a missing or unreadable local list, or a genuinely pre-v2 backup restored onto a different install. A disaster restore with no trusted list refuses unless `--keep-keys-inactive` or `--revoke-all-restored-keys` is passed. Every merge is union-only. A revoked key stays revoked.

If `revoked-keys.json` is corrupt or unreadable, Board refuses to start and refuses to mint a new install id. Stop the server. Move the corrupt file aside, for example to `revoked-keys.json.corrupt`. Then run CLI restore. With no readable local list, restore takes the disaster path and does not mint a new install id over the bad file: it unions every readable revocation source, and restored keys stay inactive unless a trusted mirror is available or you pass `--keep-keys-inactive` or `--revoke-all-restored-keys`. If the server is already running and a later corrupt denylist only blocks the mirror flush, Board stays up and Settings shows the denylist warning.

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

During the 24-hour overlap after HMAC rotation, Board also sends `X-Open-MCP-Signature-Previous: sha256=<hex>` over the same timestamp and body, using the previous secret. Receivers that know only `X-Open-MCP-Signature` keep working. When the overlap ends, Board deletes the previous secret and stops sending `X-Open-MCP-Signature-Previous`. Reject timestamps older than 5 minutes.

The signed payload includes `space_id`, the Space `slug`, and `record_url` built from Public URL plus `#/work/record/:id?space=:slug`. Record events also carry `event`, `timestamp`, `actor`, `recipient`, `record`, optional `comment`, optional `changes`, `event_id`, and `delivery_id`. Bodies and comments stay source text. Import and restore suppress per-record webhooks and emit one `import.completed` or `restore.completed` event for that Space after commit.

Member, group, and global hooks fire only for events in their own Space. The environment firehose `OPEN_MCP_WEBHOOK_URL` receives events from the default Space only. HMAC is generated by default for new member, group, and global hooks. Delivery dead reasons used by v2 include `space_mismatch`, `destination_unavailable`, and `held_for_replay`. Restored `pending` and `retrying` rows become `held`.

LAN HTTP stays off by default. Loopback HTTP is always allowed. Public hosts still require HTTPS. HTTPS to private or loopback addresses is allowed. Already-stored private HTTP targets remain grandfathered until revoked.

## Rate limits, pagination, and time zones

Defaults: 10 login failures per address and 30 global per 60 seconds; 120 requests per minute per key; 600 per minute per Space; 10 bulk calls, 4 imports, 4 exports, and 10 webhook tests per minute per key or admin session. Address is the socket address unless `OPEN_MCP_TRUST_PROXY=1`, in which case the rightmost `X-Forwarded-For` hop is used.

REST over the cap returns 429 with `Retry-After` in seconds and `{ "error": "Rate limit exceeded.", "code": "rate_limited" }`. MCP over the cap returns JSON-RPC `-32029`, message `Rate limit exceeded. Retry after <n> seconds.`, and `data.retry_after` set to the same seconds.

Record, comment, audit, delivery, and change lists use cursor pagination, 50 rows per page, on REST and MCP. The cursor is opaque and includes the Space.

Settings stores one Board timezone as an IANA name, for example `America/New_York`. `OPEN_MCP_TIMEZONE` is the initial value when Settings is empty. Until timezone is confirmed, due dates display in UTC and Settings shows "Confirm timezone". API and MCP accept an instant with an offset or `Z`, or a date-only `YYYY-MM-DD`. A date-only due date becomes overdue at the start of the next calendar day in the Board timezone. Responses return the UTC instant, the Board timezone, `due_date_only`, and `due_on`. Daily notes and the SLA sweep use the Board timezone.

## Default Board workflow

1. Seed or confirm the Directory owner.
2. Onboard each bot with its webhook URL and Bearer secret in Directory.
3. Create records with Caller and Assigned To. Assignment Group is optional.
4. Rely on member webhooks instead of polling. Bind the bot's `omcp_` key to its Directory member, or pass `actor` / `actor_id`, so self-actions do not loop.
5. Pass `expected_version` on updates. Reload and retry after a conflict.

## Upgrading from a pre-v2 install

1. Pull the new version and restart. Before the first pre-migration backup, Board creates the install id and seeds the denylist from keys already revoked in the database. Then Board writes the pre-migration backup. Each migration runs in its own transaction. On success the process listens.
2. If a migration fails, that migration rolls back. Earlier successful migrations in this boot stay applied. The process does not listen and exits non-zero. The log names the migration id, the error, and the backup file.
3. First browser load: old hashes redirect to Work, Members, Connect, or Settings. The Space switcher stays hidden because migration placed every existing row in the default Space.
4. What you see: Work with the All chip and the same records, Members with the same people and bots, Connect with the same keys (prefix and last used already stored, access read-write, all projects and labels, default Space), Settings with existing LAN HTTP and delivery values, timezone unset until you confirm it. If the install was on open admin, the banner offers Set admin password. An upgrade sets first-run to `done` and does not show the wizard.
5. Keys, webhooks, HMAC secrets, and MCP clients keep working. No key rotation is required. Existing keys gain the default Space and read-write scope. Existing bots that omit `expected_version` receive the conflict error with the current version.
6. If `OPEN_MCP_BASE_URL`, `OPEN_MCP_PUBLIC_URL`, or `PUBLIC_URL` is set, Settings shows it as the environment value. Backups taken after this upgrade are encrypted full snapshots. Older redacted export files still import as redacted exports.
7. Existing installs with no admin secret lock the Board UI and every admin API. Run `pnpm run setup` so it can append `ADMIN_PASSWORD`, then restart. Agents keep using their `omcp_` key.
8. If a later problem appears, use the rollback steps above.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the Node server |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to listen on all interfaces (LAN/Docker). |
| `OPEN_MCP_SERVER_NAME` | `open-mcp` | Server name shown in MCP `initialize` and Web UI |
| `OPEN_MCP_APP_NAME` | `Board` | Primary display name shown in the Web UI wordmark |
| `OPEN_MCP_BASE_URL` | *(inferred)* | Public URL, first environment choice. Aliases: `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL` |
| `OPEN_MCP_ALLOWED_HOSTS` | *(unset)* | Extra allowed `Host` values |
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
| `OPEN_MCP_TIMEZONE` | *(unset)* | Initial IANA timezone when Settings is empty |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global firehose webhook URL. Default Space only |
| `OPEN_MCP_WEBHOOK_SIGNING_SECRET` | *(unset)* | Optional HMAC signing secret for the env firehose URL |
| `OPEN_MCP_WEBHOOK_MAX_ATTEMPTS` | `8` | Max delivery attempts before a webhook is marked dead |
| `OPEN_MCP_WEBHOOK_RETRY_MS` | `500` | Base delay for exponential backoff with jitter |
| `OPEN_MCP_WEBHOOK_MAX_AGE_MS` | `86400000` | Max age of a queued delivery before it is marked dead |
| `OPEN_MCP_ALLOW_LAN_HTTP` | `false` | Allow plain HTTP webhook targets on RFC1918, link-local, `.local`, and `host.docker.internal` |
| `OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP` | `false` | Stop delivering to already-stored LAN HTTP targets after LAN HTTP is turned off |
| `ADMIN_PASSWORD` | *(unset)* | UI password fallback when no UI hash is stored. Setup generates it when missing. |
| `ADMIN_TOKEN` | *(unset)* | Machine credential for admin routes |
| `OPEN_MCP_INSECURE_OPEN_ADMIN` | *(unset)* | Dangerous last resort. Opens admin with no password only while never disabled and no password exists. |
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

## Connecting a local agent runtime

1. Onboard the runtime in Directory with a webhook URL, optional Bearer secret, and an HMAC signing secret.
2. Verify `X-Open-MCP-Signature`. During rotation, also accept `X-Open-MCP-Signature-Previous`.
3. Drop duplicate `X-Open-MCP-Delivery` ids.
4. Poll `list_changes` or `GET /api/changes` if the runtime was offline. Persist `next_cursor`.
5. Read `space_id` and `record_url` from the payload. Open the record in that Space.

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
