# Board v2 conventions

Single source of truth for Board v2 implementation agents. Derived only from `docs/plans/board-v2.md` at `85c5dbacb73502e7975e616e93a663d499ec83f4`.

The plan file header still says "not approved". The owner approved that commit. Where this file and the plan disagree, the plan wins and this file must be corrected. Where the plan is silent, the choice is marked **DECIDED**.

PR 1 is already implemented on PR #17. This file governs PRs 2–9. Do not change PR #16, `main`, or PR #17 from a later PR unless the owner asks.

Naming: **open-mcp** is the platform. **Board** is the notes, tickets, and handoffs app. Agents and people are named by handle, never `open-mcp`.

---

## 1. Space selector

- REST Space selector: request header `X-Open-MCP-Space`.
- The header value is the Space id or the Space slug. **DECIDED:** accept either `spc_default` or `default`, and any later Space id or slug. Responses and stored rows use the Space id.
- Space-scoped admin REST routes require the header. They do not accept `space` or `space_id` query or body fields.
- MCP admin calls use the `space` argument only. They do not use `X-Open-MCP-Space`.
- An `omcp_` key ignores both the header and a foreign `space` argument and uses its own Space. A key that passes a different `space` receives the not-found error.
- `MCP_TOKEN`, when set, is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`. It behaves like a write key for that Space and cannot pass a different `space`.
- The Web UI sends the switcher's Space in `X-Open-MCP-Space`. `/api/events`, export, and backup download use `fetch` so that header can be sent. `EventSource` is not used for `/api/events`.
- Default Space: id `spc_default`, name `Default`, slug `default`.
- `board` is an audit-only scope, not a Space. `X-Open-MCP-Space: board` is allowed only on `GET /api/audit`. No other route accepts `board`. Omitting the header on `GET /api/audit` returns rows from every scope.
- Board-wide admin routes do not take the Space header: Space list, backup list, password, and settings. **DECIDED:** `GET /api/spaces`, `POST /api/spaces`, `GET /api/backups`, `POST /api/backups`, `POST /api/backups/upload`, `GET /api/backups/:id/download`, `POST /api/backups/:id/restore`, `DELETE /api/backups/:id`, `POST /api/auth/password`, `GET /api/settings`, `PATCH /api/settings`, `GET /api/config`, session routes, and first-run routes are Board-wide.
- Writing into a Space requires `X-Open-MCP-Space` to match that Space. There is no silent cross-Space write.
- Until PR 8, the current UI keeps working on the default Space through an adapter that supplies `spc_default` when the old UI sends no Space header. Add Space stays disabled until PR 8. PR 8 removes the adapter.

---

## 2. Errors

REST error bodies are JSON objects with `error` and `code`. MCP failures are JSON-RPC errors. Scope and admin failures use HTTP 403 / MCP `-32003`. Cross-Space ids use HTTP 404 / MCP `-32004` so a key cannot probe another Space.

### 2.1 Cross-Space and missing rows

REST, HTTP 404:

```json
{ "error": "not_found", "code": "not_found" }
```

The body does not say the id exists in another Space. The same body is used when the row is absent.

MCP: JSON-RPC `-32004`, message `Not found.`

### 2.2 Missing Space

REST, HTTP 400, when a Space-scoped admin call omits `X-Open-MCP-Space`:

```json
{ "error": "Space required.", "code": "space_required" }
```

MCP, when a Space-scoped admin call omits `space`: JSON-RPC `-32602`, message `Space required.`, `data.code` = `space_required`.

### 2.3 Scope and admin

REST, HTTP 403, one of:

```json
{ "error": "This key is read-only.", "code": "scope_read_only" }
```

```json
{ "error": "This key cannot access that project.", "code": "scope_project" }
```

```json
{ "error": "This key cannot access that label.", "code": "scope_label" }
```

```json
{ "error": "This action requires admin.", "code": "admin_required" }
```

A read-only key receives `scope_read_only` before `admin_required`.

MCP scope or admin failure: JSON-RPC `-32003`, message equal to the REST `error` string, `data.code` equal to the REST `code`.

A restricted key that asks for a record outside its project or label scope receives 404 / `-32004`, including on a conflict response. It does not receive 409 for that record.

### 2.4 Version conflict and missing version

REST missing `If-Match` on a version-required mutation: HTTP 428

```json
{ "error": "Version required.", "code": "version_required" }
```

REST version mismatch: HTTP 409

```json
{ "error": "Version conflict.", "code": "version_conflict", "current": { } }
```

`current` is the current entity. A claim loser receives the same 409 with the current assignee on `current`.

MCP version mismatch, and an omitted `expected_version` on an update other than claim-by-title: JSON-RPC `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, `data.current` set to the current entity.

### 2.5 Rate limits

REST over the key, Space, bulk, import, export, or webhook-test cap: HTTP 429, header `Retry-After` in seconds, body:

```json
{ "error": "Rate limit exceeded.", "code": "rate_limited" }
```

MCP over the cap: JSON-RPC `-32029`, message `Rate limit exceeded. Retry after <n> seconds.`, `data.retry_after` set to the same seconds.

Login and setup-code lockout: HTTP 429 with `Retry-After`. **DECIDED:** login lockout body stays `{ "error": "Too many login attempts. Try again later." }` and adds `"code": "rate_limited"`. A correct password during lockout still returns 429.

Defaults: 10 login failures per address and 30 global per 60 seconds; 120 requests per minute per key; 600 per minute per Space; 10 bulk calls, 4 imports, 4 exports, and 10 webhook tests per minute per key or admin session.

### 2.6 Auth errors

| Case | HTTP | Body |
| --- | --- | --- |
| Admin route, no valid session, admin token, or key | 401 | `{ "error": "Unauthorized" }` |
| Login, wrong password | 401 | `{ "error": "Invalid credentials" }` |
| Admin locked: no UI hash, no `ADMIN_PASSWORD`, no `ADMIN_TOKEN`, insecure mode off | 403 | `{ "error": "Admin is locked", "message": "Set ADMIN_PASSWORD or ADMIN_TOKEN, or re-run pnpm run setup, then restart the server." }` |
| Missing or unknown `omcp_` key, `MCP_TOKEN`, or OAuth token on `/mcp` | 401 | `{ "error": "unauthorized" }` plus `WWW-Authenticate` |
| `Host` outside the allowlist | 400 | **DECIDED:** `{ "error": "Host not allowed.", "code": "host_not_allowed" }`. Upgrade exception: while `install_kind=upgrade` and no Public URL or non-loopback allowed host is registered, Host checks stay off so an existing phone install is not locked out. During that pending exception, a non-loopback Host still requires an `https` Origin. Loopback may stay on `http`. Enforcement turns on when that host is registered. Fresh installs still reject an unlisted Host. |
| Browser mutation with missing or mismatched `Origin` | 403 | **DECIDED:** `{ "error": "Origin not allowed.", "code": "origin_not_allowed" }` |

A missing or unknown key stays 401. Scope errors are 403 because the caller is authenticated.

**DECIDED:** v2 keeps the current auth `error` strings above. New machine-readable `code` values are added only where the plan names a code.

---

## 3. Route and tool scopes

Deny-unlisted: anything not listed is denied. CI fails if a REST route or MCP tool has no scope entry. "read" means key access `read` or `write`. "write" means key access `write` only. "admin" means an admin session or `ADMIN_TOKEN`. Project and label restrictions further narrow record tools. The public and session row is the allowlist for routes that are not key-scoped.

| Tool or route | Required scope |
| --- | --- |
| `list_directory`, `list_groups`, `list_group_members`, `list_projects`, `list_notes`, `get_note`, `read_note`, `search_notes`, `recall`, `briefing`, `open_tasks`, `pickup`, `list_activity`, `list_record_links`, `list_subtasks`, `list_changes`, `get_settings` | read |
| `GET /api/board`, `GET /api/board/:id`, `GET /api/board/:id/activity`, `GET /api/board/:id/links`, `GET /api/board/:id/subtasks`, `GET /api/directory`, `GET /api/groups`, `GET /api/groups/:id/members`, `GET /api/projects`, `GET /api/labels`, `GET /api/changes`, `GET /api/settings`, `GET /api/events` | read |
| `create_note`, `update_note`, `append_to_note`, `add_to_named_note`, `capture`, `leave_handoff`, `claim`, `complete`, `reopen_note`, `add_comment`, `set_project`, `set_tags`, `add_watcher`, `remove_watcher`, `link_records`, `unlink_records`, `delete_note`, `restore_note`, `bulk_update_notes`, `open_daily_note` | write |
| `POST /api/board`, `PATCH /api/board/:id`, `POST /api/board/:id/comment`, `POST /api/board/:id/reopen`, `POST /api/board/:id/links`, `POST /api/board/:id/unlink`, `POST /api/board/:id/trash`, `POST /api/board/:id/restore`, `POST /api/board/bulk` | write |
| `GET /api/health`, `GET /api/config`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/setup-code`, `POST /api/auth/passkey/login/options`, `POST /api/auth/passkey/login`, `GET /oauth/authorize`, `POST /oauth/authorize`, `POST /oauth/token`, `POST /oauth/register`, `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-authorization-server` | public, not a key scope |
| `POST /api/auth/password` | local request, open-admin setup, a valid setup-code grant, or an admin session when changing an existing password |
| `POST /api/auth/passkey/register/options`, `POST /api/auth/passkey/register`, `GET /api/first-run`, `PATCH /api/first-run` | admin session |
| `GET /api/keys`, `POST /api/keys`, `PATCH /api/keys/:id`, `POST /api/keys/:id/revoke`, `DELETE /api/keys/:id`, `POST /api/keys/:id/rotate`, `POST /api/connect/test`, `GET /api/directory/:id/delete-preview`, `POST /api/directory`, `PATCH /api/directory/:id`, `DELETE /api/directory/:id`, `POST /api/directory/owner`, `POST /api/directory/:id/ping`, `POST /api/groups`, `PATCH /api/groups/:id`, `DELETE /api/groups/:id`, `POST /api/groups/:id/members`, `DELETE /api/groups/:id/members/:memberId`, `POST /api/projects`, `PATCH /api/projects/:id`, `POST /api/projects/:id/archive`, `POST /api/projects/:id/restore`, `POST /api/labels`, `PATCH /api/labels/:name`, `DELETE /api/labels/:name`, `POST /api/hooks`, `PATCH /api/hooks/:id`, `DELETE /api/hooks/:id`, `POST /api/webhooks/deliveries/:id/retry`, `POST /api/webhooks/deliveries/replay-failed`, `PATCH /api/settings`, `POST /api/webhooks/revoke-grandfathered-lan-http`, `GET /api/spaces`, `POST /api/spaces`, `PATCH /api/spaces/:id`, `GET /api/spaces/:id/delete-preview`, `DELETE /api/spaces/:id`, `GET /api/backups`, `POST /api/backups`, `GET /api/backups/:id/download`, `POST /api/backups/:id/restore`, `DELETE /api/backups/:id`, `POST /api/backups/upload`, `POST /api/board/:id/copy`, `POST /api/board/reset`, `GET /api/sessions`, `DELETE /api/sessions`, `DELETE /api/sessions/:id` | admin |
| `export_board`, `import_board`, `purge_note`, `list_admin_audit`, `list_webhook_deliveries`, `list_global_webhooks`, `preview_delete_directory_member`, `test_directory_webhook`, `test_group_webhook`, `test_global_webhook`, `sweep_overdue` | admin |
| `GET /api/board/export`, `POST /api/board/import`, `DELETE /api/board/:id`, `GET /api/audit`, `GET /api/webhooks/deliveries`, `GET /api/hooks`, `POST /api/directory/:id/test-webhook`, `POST /api/groups/:id/test-webhook`, `POST /api/hooks/:id/test`, `POST /api/board/sweep-overdue` | admin |
| `create_directory_member`, `update_directory_member`, `delete_directory_member`, `create_group`, `update_group`, `delete_group`, `add_group_member`, `remove_group_member`, `create_project`, `update_project`, `archive_project`, `restore_project`, `create_label`, `rename_label`, `delete_label`, `create_global_webhook`, `update_global_webhook`, `delete_global_webhook`, `retry_webhook_delivery`, `replay_failed_webhook_deliveries`, `revoke_grandfathered_lan_http`, `update_settings`, `create_api_key`, `update_api_key`, `revoke_api_key`, `delete_api_key`, `rotate_api_key` | admin |
| Matching admin REST routes for those tools, plus Spaces, backups, reset, and password | admin |
| `list_spaces`, `create_space`, `update_space`, `delete_space`, `preview_delete_space`, `list_backups`, `create_backup`, `restore_backup`, `delete_backup` | admin |

`pickup`, `briefing`, and `open_tasks` are read tools. `claim` and `complete` are write tools.

**DECIDED:** a route or tool added after this file must be appended to this table in the same PR. Until that row exists, the deny-unlisted check fails.

---

## 4. Schema names

Existing migrations on the approved baseline already use `core_0001`–`core_0003` and `notes_0001`–`notes_0008`. New ids start after those. The plan does not number migrations. The reservation below is **DECIDED** so parallel PRs do not collide. A PR may use only its reserved ids. Unused reserved ids stay unused. Do not reuse an id.

| PR | Reserved migration ids |
| --- | --- |
| PR 1 | none. PR 1 is files and runtime behavior, not a schema migration |
| PR 2 | `notes_0009_spaces`, `notes_0010_space_columns` |
| PR 3 | `core_0004_admin_auth`, `core_0005_admin_sessions` |
| PR 4 | `core_0006_key_scopes`, `notes_0011_labels` |
| PR 5 | `notes_0012_versions_and_dates` |
| PR 6 | `core_0007_backup_catalog` |
| PR 7 | `notes_0013_webhook_space` |
| PR 8 | `notes_0014_first_run` |
| PR 9 | none |

Each migration is idempotent and runs in its own transaction.

### 4.1 Spaces

Table `spaces`:

| Column | Notes |
| --- | --- |
| `id` | text primary key. Default row `spc_default` |
| `name` | `Default` for the default Space |
| `slug` | `default` for the default Space. Unique |
| `version` | integer not null default 1 |
| `created_at` | timestamptz |
| `updated_at` | timestamptz |

**DECIDED:** those are the `spaces` columns. The plan names the table, the default id, name, and slug, and requires `version` on Spaces.

`space_id` text not null, foreign key to `spaces(id)`, indexed, on: `board_notes`, `directory_members`, `assignment_groups`, `group_members`, `projects`, `labels`, member webhook columns on `directory_members`, group webhook columns on `assignment_groups`, `note_hooks`, `mcp_keys`, `webhook_deliveries`, `board_change_log`, `mcp_key_events`, `record_activities`, `record_links`, `mcp_oauth_tokens`, `mcp_oauth_codes`, and Space rows in `admin_audit_log`. Existing rows receive `spc_default`.

**DECIDED:** comments stay `record_activities` rows. There is no separate comments table.

Composite unique keys `(space_id, id)` on `directory_members`, `assignment_groups`, `projects`, and `board_notes`. Composite foreign keys keep assignee, group, project, parent, link, watcher, and key member in the row's Space.

Per-Space unique indexes: `(space_id, lower(handle))` on members, `(space_id, slug)` on projects and groups, `(space_id, name)` on labels.

### 4.2 Version and date-only columns

`version integer not null default 1` on `board_notes`, `directory_members`, `assignment_groups`, `projects`, `labels`, `note_hooks`, and `spaces`. **DECIDED:** member and group webhook edits bump the member or group `version`. Global hook edits bump the `note_hooks` `version`.

On `board_notes`: `due_on date`, `due_date_only boolean not null default false`, `sla_on date`, `sla_date_only boolean not null default false`. Existing rows keep their UTC instant and `due_date_only=false`.

### 4.3 Key scope columns

On `mcp_keys`: `space_id`, `access` (`read` or `write`), `project_ids`, `label_names`, `restriction_mode` (`open` or `deny_all`). Existing keys become `write`, empty project list, empty label list, `restriction_mode=open`, Space `spc_default`.

**DECIDED:** `project_ids` and `label_names` are JSON text arrays, matching the existing `watch_list` and `webhook_labels` storage.

### 4.4 Labels

Table `labels`: `id`, `space_id`, `name`, `version`, `created_at`, `updated_at`. **DECIDED:** these columns. Names are stored lowercase and unique per Space.

### 4.5 Sessions, password, passkeys, setup codes

Table `admin_sessions`: `id`, `token_hash`, `created_at`, `last_seen_at`, `expires_at`, `user_agent`. **DECIDED:** column names. The plan requires id, created, last seen, expiry, user agent, and a hash of the cookie value. Expiry is 14 days.

Table `admin_password`: `id`, `password_hash`, `updated_at`. **DECIDED:** one row, `id = 'ui'`. The hash is Argon2id, memory 19456 KiB, 2 iterations, parallelism 1, 16-byte salt, and the stored value records algorithm and parameters.

Table `admin_passkeys`: `id`, `credential_id`, `public_key`, `sign_count`, `label`, `created_at`. **DECIDED:** column names. Optional.

Table `admin_setup_codes`: `id`, `code_hash`, `expires_at`, `consumed_at`, `created_at`. **DECIDED:** the plan requires a hashed single-use code with a 10-minute expiry and does not name the table.

Table `admin_setup_grants`: `id`, `code_id`, `expires_at`, `consumed_at`, `created_at`. **DECIDED:** a valid code creates a short-lived grant for that browser only.

Cookie name stays `omcp_admin`.

### 4.6 Audit

Table `admin_audit_log`: `id`, `space_id`, `at`, `actor_type`, `actor_id`, `actor_label`, `action`, `entity_type`, `entity_id`, `summary`.

`actor_type` is one of `admin_session`, `admin_token`, `mcp_token`, `api_key`. Board-wide rows store `space_id` `board`. No secrets in `summary`.

### 4.7 Backups, denylist, install id, mirror queue

Backups are encrypted files, not a substitute for the denylist. **DECIDED:** catalog table `backup_catalog` so Settings can list a failed backup: `id`, `file_name`, `scope` (`space` or `board`), `space_id`, `reason`, `status` (`ok` or `failed`), `byte_size`, `protected`, `created_at`, `error`. Reasons: `scheduled`, `manual`, `pre_reset`, `pre_delete`, `pre_migration`, `pre_restore`.

Denylist file: `revoked-keys.json`. **DECIDED:** JSON fields `version`, `install_id`, `entries`. Each entry is `{ "id", "token_hash" }`. `version` is `1`. `install_id` is 32 hex characters.

Paths:

- PGlite: `<PGLITE_DATA_DIR>/revoked-keys.json`, default `.open-mcp-data/revoked-keys.json`
- Postgres: `<OPEN_MCP_STATE_DIR>/revoked-keys.json`
- Docker default when `OPEN_MCP_STATE_DIR` is unset: `/data/open-mcp/revoked-keys.json`

Mirror file: `revoked-keys.json.enc` under `OPEN_MCP_BACKUP_MIRROR_DIR`.

Mirror queue file: `denylist-mirror-queue.json` in the same directory as `revoked-keys.json`. **DECIDED:** `{ "pending": true, "at": "<ISO-8601>", "error": "<message>" }`.

`.gitignore` includes `revoked-keys.json`, `revoked-keys.json.enc`, and `denylist-mirror-queue.json`.

Backup header fields already required by the plan: `key_id`, `install_id`. **DECIDED:** keep `format`, `version`, `created_at`, `reason`, `nonce`, `tag`, and `ciphertext` as the PR 1 format, with `format` = `open-mcp-backup` and `version` = 1.

### 4.8 Push subscriptions

Section 5.10 is a later phase and is not part of PRs 2–9. Names are reserved so a later change does not invent different ones. **DECIDED:** table `push_subscriptions` with `id`, `space_id`, `session_id`, `endpoint`, `p256dh`, `auth`, `created_at`. No PR 2–9 migration creates this table.

### 4.9 Settings keys

`board_settings` keys: `public_url`, `timezone`, `first_run`, `install_kind`, `open_admin_disabled`, `hook_key_saved`, `audit_retention_days`, `delivery_retention_days`, `backup_interval`, `backup_retention`, `backup_mirror_dir`.

`first_run` JSON: `{ "status", "step", "memberId", "keyId", "updatedAt" }`. `status` is `in_progress`, `done`, or `skipped`.

`install_kind` is `fresh` or `upgrade`.

---

## 5. Environment variables

Existing variables stay valid. New or newly required names:

| Variable | Role |
| --- | --- |
| `OPEN_MCP_HOOK_KEY` | Required for encrypted backups and webhook secret encryption. At least 16 characters. The development fallback `open-mcp-local-dev-hook-encryption-key` cannot write a full backup |
| `OPEN_MCP_HOOK_KEY_PREVIOUS` | Previous hook key, only while older backups still need to decrypt |
| `OPEN_MCP_STATE_DIR` | Directory for `revoked-keys.json` on Postgres, and in Docker |
| `OPEN_MCP_BACKUP_DIR` | Backup directory. Default `backups/` under the state directory |
| `OPEN_MCP_BACKUP_MIRROR_DIR` | Optional second copy of backups and the encrypted denylist |
| `OPEN_MCP_MCP_TOKEN_SPACE` | Space id bound to `MCP_TOKEN`. Default `spc_default` |
| `OPEN_MCP_TIMEZONE` | Initial IANA timezone when Settings is empty |
| `OPEN_MCP_BASE_URL` | Public URL, first environment choice |
| `OPEN_MCP_PUBLIC_URL` | Public URL, second choice |
| `PUBLIC_URL` | Public URL, third choice |
| `OPEN_MCP_ALLOWED_HOSTS` | Extra allowed `Host` values |
| `OPEN_MCP_TRUST_PROXY` | Honor forwarded headers only when `1` and the socket peer is loopback. Prefer `Tailscale-User-Login` over `X-Forwarded-For`. |
| `OPEN_MCP_INSECURE_OPEN_ADMIN` | Dangerous open admin, only while never disabled and no password exists |
| `ADMIN_PASSWORD` | UI password fallback when no UI hash is stored |
| `ADMIN_TOKEN` | Machine credential for admin routes |
| `MCP_TOKEN` | Space-bound MCP bearer |
| `PGLITE_DATA_DIR` | Embedded database directory |
| `DATABASE_URL` | Postgres connection string |
| `OPEN_MCP_WEBHOOK_URL` | Environment firehose. Default Space only |
| `OPEN_MCP_WEBHOOK_SIGNING_SECRET` | HMAC secret for that firehose |
| `OPEN_MCP_APP_NAME` | UI display name |
| `OPEN_MCP_SERVER_NAME` | MCP server name |
| `OPEN_MCP_ALLOW_LAN_HTTP` | LAN HTTP webhook targets |
| `OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP` | Stop grandfathered LAN HTTP targets |

VAPID private key is later-phase. **DECIDED:** reserve `OPEN_MCP_VAPID_PUBLIC_KEY` and `OPEN_MCP_VAPID_PRIVATE_KEY`. PRs 2–9 do not read them.

---

## 6. Webhook headers and payload

Signature format stays the current one.

| Header | Value |
| --- | --- |
| `X-Open-MCP-Timestamp` | Unix seconds |
| `X-Open-MCP-Signature` | `sha256=<hex>`, HMAC-SHA256 over `${timestamp}.${rawBody}` |
| `X-Open-MCP-Signature-Previous` | Same `sha256=<hex>` format, previous secret, only during the 24-hour rotation overlap |
| `X-Open-MCP-Delivery` | Delivery id |
| `X-Open-MCP-Event-Id` | Event id |
| `X-Open-MCP-Event` | Event name |

Receivers that know only `X-Open-MCP-Signature` keep working during and after rotation. When the overlap ends, Board deletes the previous secret and stops sending `X-Open-MCP-Signature-Previous`.

Payload fields that v2 adds to every signed Space event: `space_id`, Space `slug`, and `record_url`. `record_url` is Public URL plus `#/work/record/:id?space=:slug`.

**DECIDED:** keep the current payload fields and add those three. Record events carry `event`, `timestamp`, `actor`, `recipient`, `record`, optional `comment`, optional `changes`, `event_id`, and `delivery_id`. `record` keeps `id`, `title`, `status`, `priority`, `kind`, `project`, `caller_id`, `assigned_to_id`, `watch_list`, `group_id`, `for`, `claimed_by`, `parent_id`, `due_at`, `sla_at`, and adds `due_on`, `due_date_only`, `sla_on`, `sla_date_only`, and `version`. Bodies and comments stay source text, not HTML.

Import and restore suppress per-record webhooks and emit one `import.completed` or `restore.completed` event for that Space after commit.

Delivery dead reasons used by v2: `space_mismatch`, `destination_unavailable`, `held_for_replay`. Restored `pending` and `retrying` rows become `held`.

---

## 7. Time zone and date-only values

- Board timezone is one IANA name in Settings, for example `America/New_York`.
- `due_at` and `sla_at` are UTC instants.
- A date-only value is the string `YYYY-MM-DD`. It also stores `due_on` or `sla_on` and sets `due_date_only` or `sla_date_only`. Board does not infer date-only from a midnight timestamp.
- API and MCP accept an instant with an offset or `Z`, or a date-only `YYYY-MM-DD`.
- A date-only due date becomes overdue at the start of the next calendar day in the Board timezone. The stored instant is that boundary in UTC.
- Responses return the UTC instant, the Board timezone, `due_date_only`, and `due_on`. Clients display `due_on` when `due_date_only` is true. Otherwise they display the instant in the Board timezone.
- Overdue means the stored UTC instant is at or before now, status is not done, and the record is not archived.
- Daily notes and the SLA sweep use the Board timezone, not the server zone or the phone zone.
- DST gap: a missing local time moves forward to the next valid instant. DST overlap: a repeated local time uses the earlier offset.
- Changing the timezone recomputes date-only UTC instants from the stored original date. Instant due dates stay unchanged.

---

## 8. Version-required and exempt operations

Editable entities start at version 1 and increase by 1 on every successful write: records, members, groups, projects, labels, hooks, and Spaces.

GET responses include `version` and `ETag: "<version>"`. REST updates send `If-Match: "<version>"`. MCP update tools require `expected_version`, except claim by title.

| Operation | Version required | Bumps record version |
| --- | --- | --- |
| Update fields, claim by id, complete, archive, restore, purge | Yes | Yes |
| Comment, append, `add_to_named_note` | Yes | Yes |
| Add or remove watcher, link, unlink | Yes | Yes |
| Label rename, label delete, project rename | No per-record version from the caller. The server bumps each affected record | Yes |
| Create | No | Starts at 1 |
| Claim by title | Optional | Yes on success |
| Read, search, list | No | No |

**DECIDED:** member, group, project, label, hook, and Space updates use the same `If-Match` / `expected_version` rule as records. Create of those entities starts at version 1 and does not require a version.

Bulk update sends an expected version per id. Conflicting ids stay unchanged. Updated ids commit together.

Claim is atomic. A second claim by the same actor succeeds and does not change the assignee.

---

## 9. Branches and bases

PRs land on `dev` in order 1 through 9. Each landed PR leaves `dev` deployable. PRs 2–9 may be built in parallel only by branching from the base below and rebasing when that base moves.

| PR | Branch | Base |
| --- | --- | --- |
| 2 Spaces | `board-v2/pr2-spaces` | `dev` after PR 1 has landed. Until then, the PR 1 branch |
| 3 Auth | `board-v2/pr3-auth` | `board-v2/pr2-spaces` until PR 2 lands, then `dev` |
| 4 Scopes | `board-v2/pr4-scopes` | `board-v2/pr3-auth` until PR 3 lands, then `dev` |
| 5 Versions | `board-v2/pr5-versions` | `board-v2/pr4-scopes` until PR 4 lands, then `dev` |
| 6 Backup UI | `board-v2/pr6-backup-ui` | `board-v2/pr5-versions` until PR 5 lands, then `dev` |
| 7 Webhooks | `board-v2/pr7-webhooks` | `board-v2/pr6-backup-ui` until PR 6 lands, then `dev` |
| 8 Screens | `board-v2/pr8-screens` | `board-v2/pr7-webhooks` until PR 7 lands, then `dev` |
| 9 Docs | `board-v2/pr9-docs` | `board-v2/pr8-screens` until PR 8 lands, then `dev` |

**DECIDED:** every swarm branch uses the `board-v2/` prefix. The owner's short names `pr3-auth` through `pr9-docs` are the suffixes. Stacked bases are required because a later PR cannot compile against schema an earlier PR has not published.

Do not open these PRs against `main`. Target `dev`.

---

## 10. Ownership

A PR edits only the files it owns, plus the docs that PR changes. Shared files may be touched only for that PR's behavior. Do not reformat or rename another PR's module.

| PR | Owns |
| --- | --- |
| 2 | `spaces` schema, `space_id` backfill, composite keys, Space filters on queries, SSE, search, counts, and sweeps, default-Space adapter, `X-Open-MCP-Space` parsing, `POST /api/board/:id/copy` |
| 3 | Admin password hash, `admin_sessions`, Origin and host checks, setup code, local recovery, open-admin to password path, `scripts/admin-recover` and setup-code commands |
| 4 | Key scope columns and enforcement, label registry, admin-only export/import/purge, deny-unlisted CI check |
| 5 | `version`, date-only columns, `If-Match`, `expected_version`, 409 / `-32009`, atomic claim |
| 6 | Backup Settings UI, retention, mirror status, phone upload and download, backup catalog |
| 7 | Webhook `space_id` payload, HMAC default and overlap, `X-Open-MCP-Signature-Previous`, fair per-Space queues, delivery Space checks |
| 8 | v2 screens, first run, pagination UI, mobile standards, PWA cleanup, removal of the default-Space adapter, Add Space |
| 9 | Documentation gaps left by earlier PRs. No schema and no behavior change |

**DECIDED file ownership for the hot spots:**

- `packages/tools-notes/src/migrations.ts` and `packages/mcp-core/src/migrations.ts`: append only the reserved ids for that PR.
- `packages/mcp-core/src/backup.ts`, `denylist.ts`, `scripts/restore.mjs`: PR 1 owns the format and CLI. PR 6 owns Settings routes and UI. PR 2–5 and PR 7 do not change backup cryptography.
- `apps/server/src/server/app.ts`: each PR adds only its own routes and guards.
- `apps/server/src/client/**`: PR 8 owns the screen rewrite. Earlier PRs do not restyle the current UI except for a required adapter or error string.
- `packages/tools-notes/src/store.ts` and `tools.ts`: the PR that owns the behavior edits the matching functions. Do not move unrelated tools.
- `README.md`, `AGENTS.md`, `docs/SKILL.md`, `.env.example`, `scripts/setup.mjs`: the PR that changes the behavior updates the docs it changes. PR 9 only fills remaining gaps.

---

## 11. Tests and CI

A v2 PR is not ready until typecheck, unit tests, build, and Playwright pass.

**DECIDED names:**

- Unit and integration files: `packages/mcp-core/test/<topic>.test.ts`, `packages/tools-notes/test/<topic>.test.ts`, `apps/server/test/<topic>.test.ts`, `scripts/<topic>.test.mjs`.
- Test titles state the behavior and the expected code, for example `cross-Space record id returns 404 not_found`.
- Playwright files: `apps/server/e2e/<topic>.spec.ts`. Desktop project plus iPhone SE and iPhone 15 Pro Max where section 6.5 or 7.4 requires a phone viewport.
- CI workflow: `.github/workflows/ci.yml`.
- Job `verify` on `ubuntu-latest`: install, build core packages, typecheck, unit tests, build, Playwright.
- Job `windows-denylist` on `windows-latest`: denylist, revocation, backup, and CLI restore tests, including `EPERM` / `EBUSY` rename retry and skipped directory fsync.

Each PR adds the tests section 7.4 assigns to its behavior. PR 2 adds Space isolation. PR 4 adds scope denial and unlisted-route denial. PR 5 adds concurrency. PR 6 adds backup UI and phone upload. PR 7 adds signature overlap. PR 3 adds CSRF, host allowlist, local-request detection, and recovery. PR 1 already owns encrypted backup opacity, CLI restore, and Windows denylist coverage.

Do not skip or weaken an existing test to land a later PR.
