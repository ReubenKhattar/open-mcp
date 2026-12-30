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

`pnpm run setup` creates `.env` with a generated 64-char `OPEN_MCP_HOOK_KEY`, builds the workspace, runs migrations on embedded PGlite, seeds the Directory owner, optionally onboards a bot, and writes `install_kind`. Setup never writes `ADMIN_PASSWORD`. Set a UI password from a local Board request, or use `pnpm run admin:setup-code` from a phone. When `OPEN_MCP_INSECURE_OPEN_ADMIN=1`, setup does not mint an API key unless `--label` asks for one. Store `OPEN_MCP_HOOK_KEY` separately from backups, for example in a password manager. Board writes scheduled encrypted backups (daily by default) under `OPEN_MCP_BACKUP_DIR` and copies them to `OPEN_MCP_BACKUP_MIRROR_DIR` when that path is set. Take an on-demand encrypted backup with `pnpm run backup`, or restore from Setup. When the server is running, `pnpm run backup` calls the backup API at `OPEN_MCP_BASE_URL`, then `http://127.0.0.1:$PORT`, then port 3000. Restore a backup with `pnpm run restore -- --file <backup> --yes` while the server is stopped. If `revoked-keys.json` is corrupt, move that file aside and run the same restore. CLI restore then takes the disaster path and does not mint a new install id over the bad file. Agents use the `omcp_` API key on `/mcp`, not the admin password. Assignment Groups are optional. The Node server binds `127.0.0.1` by default. If you do not pass `--port` or `PORT` and `3000` is already in use, setup selects a free port and writes it to `.env`. An explicit `--port` or `PORT` that is already taken fails immediately with a collision message. Open `http://127.0.0.1:3000` for the Web UI. A fresh install opens first run: set the admin password, confirm the owner, timezone, and Spaces, add a bot or skip to a key, copy the `omcp_` secret once, paste the client snippet, and test the connection. Resume continues at the first incomplete step. Restart first run from Settings starts the guide again and keeps existing members and keys. Connect directly to `http://127.0.0.1:3000/mcp`, using the port printed by setup if it changed. `/mcp` requires a valid `omcp_` Bearer token or OAuth access token.

Non-interactive bootstrap (great for scripts & bots):

```bash
pnpm run setup -- --non-interactive --owner "Roob" --bot "Alfred" --bot-role "Chief of Staff" --label alfred --port 3000
```

## Features

- **Zero-config local run:** Works immediately on embedded PGlite with no database install. Set `DATABASE_URL` to switch to PostgreSQL automatically.
- **Modular MCP architecture:** `@open-mcp/core` handles the HTTP JSON-RPC transport (protocol `2025-03-26` and `2024-11-05`, batching, CORS, optional SSE), pluggable tool modules, API keys, OAuth 2.1 + PKCE, rate limiting, and audit logs.
- **Board module (`@open-mcp/tools-notes`):** 60 MCP tools covering Directory users/bots, notes, handoffs, optional assignment groups and rosters, projects, activity timeline, signed webhook delivery queue, label routing, changed-since polling, parent/subtask and dependency links, due dates/SLAs, search, daily notes, trash/restore, and JSON export/import. Admin backup tools `list_backups`, `create_backup`, `restore_backup`, and `delete_backup` bring the `/mcp` total to 64 and require `ADMIN_TOKEN`.
- **Directory + webhook-first routing:** Onboard a user or bot in one step (name, handle, role, webhook URL, Bearer secret, optional HMAC signing secret, label subscriptions, event preferences). Records default to **Caller**, **Assigned To**, and optional **Watch List**. Create/assign/reassign/reopen notify the assignee and any Assignment Group roster; resolve/close/block/status/comments notify Caller and Watch List. Targets can also subscribe to record labels such as `for:local-agent`. The acting member never receives their own webhook. A target that matches more than one route still gets one delivery per event.
- **Reliable webhook queue:** Deliveries are persisted before send. Failures (connection refused, timeout, 5xx, 429) retry with exponential backoff and jitter until the configured attempt/age limit, then become dead. The queue survives restart. Delivery is **at-least-once**; order per target is best-effort. Receivers should drop duplicate `X-Open-MCP-Delivery` ids.
- **Webhook Delivery Log:** Every delivery is recorded with status (`pending` / `retrying` / `delivered` / `dead`), attempt count, next attempt time, last error, delivery id, and event id. Replay a single delivery or all failed deliveries for a target.
- **Optional Assignment Groups:** Shared queues remain available, with Directory member rosters and **My Groups' Work**. 1-to-1 bot/human handoffs do not require a fake one-person group.
- **Dual authentication:** Labeled, individually revocable `omcp_` API keys (with per-key call audit logs) plus OAuth 2.1 + PKCE discovery and dynamic client registration. Send a key as `Authorization: Bearer <omcp_key>` or `X-API-Key: <omcp_key>` on `/mcp` and on REST. Both headers use the same scope and role rules. Keys can optionally bind to a Directory member so MCP mutations attribute `actor_id` automatically. Rotating a key mints a replacement and leaves the old key active until an operator revokes it. The rotate response includes `oldKeyStillActive: true`, the old key id and prefix, and the message "old key still active, revoke it when clients are switched". The old secret is never returned.
- **Spaces:** Board stores records, members, keys, and hooks in a Space. The default Space is `spc_default`. Space-scoped admin REST calls require `X-Open-MCP-Space`. A missing header returns `space_required`. Record JSON from `GET /api/board`, `GET /api/board/:id`, create, PATCH, reopen, trash, restore, copy, and bulk includes `spaceId` and `spaceSlug`. SSE `/api/events` record events include the same Space fields. MCP `get_note`, `read_note`, `list_notes`, and `search_notes` print `space_id` and `space_slug`. `POST /api/board/:id/copy` copies a record from the selected Space into `target_space_id`, keeping only title, body, kind, status, priority, and due date.
- **Encrypted webhooks:** AES-256-GCM encrypted Bearer and HMAC signing secrets at rest. Directory member webhooks are the default delivery path. The global webhook remains an optional firehose/audit hook. A global hook with no label filters still receives every record change. Includes such as `for:alfred` limit it to matching records; excludes such as `-watchdog` skip those records and win over includes. Delivery logs never store secrets or Authorization headers.
- **Changed-since polling:** `GET /api/changes` and MCP `list_changes` return records after an opaque sequence cursor, filterable by assignee, label, and group.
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
| `OPEN_MCP_RESET_ALLOWED_HOSTS` | *(unset)* | Set to `1` for one start to clear persisted allowed hosts and the saved Public URL after a scheme lockout. Prefer `pnpm run admin:hosts -- --reset` with the server stopped. `OPEN_MCP_BASE_URL` still applies after restart. |
| `OPEN_MCP_OWNER_NAME` | `Owner` | Directory owner display name seeded on first boot |
| `OPEN_MCP_OWNER_HANDLE` | *(derived)* | Optional Directory owner handle |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string; omit to use embedded PGlite |
| `PGLITE_DATA_DIR` | `.open-mcp-data` | Local directory for PGlite storage |
| `MCP_TOKEN` | *(unset)* | Optional static bearer token for single-token MCP access. Bound to one Space |
| `OPEN_MCP_MCP_TOKEN_SPACE` | `spc_default` | Space id bound to `MCP_TOKEN` |
| `OPEN_MCP_HOOK_KEY` | *(required; generated by setup)* | Secret (>= 16 chars) for AES-256-GCM webhook bearer encryption and encrypted backups. Store it separately from backups, for example in a password manager. A pre-migration backup is skipped when the database is empty. |
| `OPEN_MCP_STATE_DIR` | *(data dir or `/data/open-mcp` in Docker)* | Directory for `revoked-keys.json` when using Postgres |
| `OPEN_MCP_BACKUP_DIR` | `backups/` under the state directory | Local encrypted backup directory |
| `OPEN_MCP_BACKUP_MIRROR_DIR` | *(unset)* | Optional second copy of backups and the encrypted denylist. A mirror failure leaves the local backup in place and shows a warning in Setup |
| `OPEN_MCP_WEBHOOK_URL` | *(unset)* | Optional global firehose webhook URL for default Space record change events only |
| `OPEN_MCP_WEBHOOK_SIGNING_SECRET` | *(unset)* | Optional HMAC signing secret for the env firehose URL |
| `OPEN_MCP_WEBHOOK_MAX_ATTEMPTS` | `8` | Max delivery attempts before a webhook is marked dead |
| `OPEN_MCP_WEBHOOK_RETRY_MS` | `500` | Base delay for exponential backoff with jitter |
| `OPEN_MCP_WEBHOOK_MAX_AGE_MS` | `86400000` | Max age of a queued delivery before it is marked dead |
| `OPEN_MCP_ALLOW_LAN_HTTP` | `false` | Allow plain HTTP webhook targets on RFC1918, link-local, `.local`, and `host.docker.internal`. Loopback HTTP is always allowed. Public hosts still require HTTPS. |
| `OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP` | `false` | Stop delivering to already-stored LAN HTTP targets after LAN HTTP is turned off. Default keeps those grandfathered targets working. |
| `ADMIN_PASSWORD` / `ADMIN_TOKEN` | *(unset)* | `ADMIN_PASSWORD` is the login fallback when no UI password hash is stored. `ADMIN_TOKEN` is a machine credential for admin routes and is not accepted on the login form. Setup never writes `ADMIN_PASSWORD`. |
| `OPEN_MCP_ALLOWED_HOSTS` | *(unset)* | Extra allowed `Host` values. Loopback, `host.docker.internal`, and the Public URL host are allowed automatically. A bare non-loopback host is treated as HTTPS for the `Secure` cookie. |
| `OPEN_MCP_INSECURE_OPEN_ADMIN` | *(unset)* | Dangerous last resort. Opens admin with no password only while open admin has never been disabled and no password exists. Saving a password turns it off permanently. |
| `OPEN_MCP_TRUST_PROXY` | *(unset)* | Set to `1` behind Tailscale Serve or another trusted reverse proxy. Forwarded headers, including `X-Forwarded-Host`, are used only when this is `1` and the socket peer is loopback. `Tailscale-User-Login` wins over `X-Forwarded-For`. Existing Serve installs must set this. |
| `OPEN_MCP_ADMIN_LOGIN_MAX_FAILURES` | `10` | Failed admin password/token attempts allowed per client IP in the window |
| `OPEN_MCP_ADMIN_LOGIN_GLOBAL_MAX_FAILURES` | `30` | Failed admin password/token attempts allowed across all IPs in the window. Then login, OAuth authorize, and invalid admin credentials return 429 with `Retry-After`. A valid session cookie or `ADMIN_TOKEN` still works during that lockout. |
| `OPEN_MCP_ADMIN_LOGIN_WINDOW_MS` | `60000` | Window for the per-IP and global admin failure caps |
| `DEFAULT_PROJECT` | `Inbox` | Default project name when omitted |
| `ALLOW_QUERY_TOKEN` | `false` | Set to `true` to allow `?token=` auth on `/mcp` |

## Key rotation

Connect → Rotate creates a replacement key and shows the new secret once. The old key stays active until you revoke it. After rotate, Board says the old key is still active and offers **Revoke old key**, which asks for a short confirm and calls `POST /api/keys/:id/revoke`.

## Reset

Settings → Danger zone can reset the current Space. The operator types the Space name, and the whole-Board reset requires typing `RESET`. `POST /api/board/reset` is admin-only, requires a matching browser `Origin`, and requires `X-Open-MCP-Space` for a Space reset. Board writes an encrypted backup first, cancels queued deliveries, deletes that Space's records and keys, reseeds the owner and Inbox, and writes a Board audit row. A wrong or missing confirmation changes nothing.

## Security

Admin login, setup-code attempts, OAuth authorize, and invalid admin tokens are rate-limited. Login and setup-code failures use separate buckets. During a lockout, `POST /api/auth/login` returns 429 even if the password is correct, so the endpoint is not a password oracle. An already-logged-in session cookie or a valid `ADMIN_TOKEN` keeps working. If a request presents both a session cookie and an invalid `Authorization` or `X-Admin-Token` header, Board returns 401 and does not fall through to the cookie. Browser mutations require an `Origin` whose scheme, host, and port match the registered origin. A state-changing request that sends `Sec-Fetch-Site: cross-site` is rejected with 403 even when that Origin matches. `same-origin`, `same-site`, `none`, and a missing header are allowed. Missing-header clients still pass the existing Origin and key checks. Default ports are normalized, so `https` on 443 and `http` on 80 match a host with no port. A `Host` outside the allowlist returns 400 once a Public URL or tailnet host is registered. On upgrade, if no Public URL or non-loopback allowed host is set, Host checks stay off and the server logs a warning until that host is registered. During that pending exception, a non-loopback Host still requires an `https` Origin. Loopback (`127.0.0.1`, `::1`, `localhost`) may stay on `http`. A bare non-loopback host in `OPEN_MCP_ALLOWED_HOSTS` is treated as HTTPS, so the session cookie sets `Secure` behind Tailscale Serve. Rate limits key on the socket address unless `OPEN_MCP_TRUST_PROXY=1` and the socket peer is loopback. Then Board prefers `Tailscale-User-Login` and otherwise uses the rightmost `X-Forwarded-For` hop. Sessions are stored on the server and expire after 14 days. Set or change the UI password from the Board; the hash is Argon2id. If the Board is locked, a local request may set the password, and a phone uses `pnpm run admin:setup-code`. The setup code stays unused until the password is saved. A weak or failed password does not use it up. Concurrent submits of the same code mint only one grant. Stop the server, then run `pnpm run admin:recover` to clear the UI hash and sign out every session. Recovery does not turn open admin back on. Backups exclude the admin password hash, sessions, and setup-code rows; restore keeps the current admin rows. Restore also keeps the current `install_kind` and never clears `open_admin_disabled`. Agents continue to use `omcp_` API keys on `/mcp`.

## Upgrading

Existing installs with no UI password, `ADMIN_PASSWORD`, or `ADMIN_TOKEN` lock the Board UI and every admin API after this upgrade. `/mcp` API-key auth is unchanged. Setup never writes `ADMIN_PASSWORD`.

1. **Linux / macOS:** from the repo root, run `pnpm run setup -- --base-url https://<name>.ts.net` so the phone host is registered. Setup sets `OPEN_MCP_TRUST_PROXY=1` for a Serve URL. Restart with `pnpm start`. Set a UI password from a local request, or run `pnpm run admin:setup-code` for a phone.
2. **Windows PowerShell:** stop the server if it is running, then `pnpm run setup -- --base-url https://<name>.ts.net`, then restart. Recovery is `pnpm run admin:recover` after the server is stopped.
3. **Docker:** set `OPEN_MCP_BASE_URL` to the reachable URL. If that URL is Tailscale Serve, also set `OPEN_MCP_TRUST_PROXY=1`. Then `docker compose up -d --build`.
4. If this upgrade has no Public URL or tailnet host yet, Board logs a warning and does not enforce the Host allowlist until that host is registered. Settings shows the same warning. During that pending exception, browser mutations on a non-loopback Host must send an `https` Origin. Loopback may stay on `http`. Existing Serve installs must set `OPEN_MCP_TRUST_PROXY=1` so login limits can tell phones apart.
5. Sign in to the Web UI. Agents keep using their `omcp_` key.
6. `OPEN_MCP_INSECURE_OPEN_ADMIN=1` restores the old open admin behavior and is unsafe. Use it only as a last resort, then set a password and unset the flag.

The locked page in the Web UI shows the same steps.

## Running on Windows (PowerShell)

The platform is cross-platform (Node.js 20+ on Windows, macOS, and Linux):

```powershell
pnpm install
pnpm run setup -- --non-interactive --owner "Roob" --label alfred
Start-Process pnpm -ArgumentList "start" -WindowStyle Hidden
Invoke-RestMethod -Uri "http://localhost:3000/api/health"
```

Forgot the UI password on Windows: stop the Board process first (`Stop-Process` on the `node`/`pnpm` PID, or close the window that ran `pnpm start`). PGlite locks the data directory while the server is running. Then:

```powershell
pnpm run admin:recover
pnpm start
```

## Docker (Universal Fallback — Windows Docker Desktop, macOS, Linux, NAS)

```bash
cp .env.example .env
# Set ADMIN_PASSWORD in .env — required for the admin UI on every bind, including Docker
docker compose up -d --build
```

## Deploying to Vercel

1. Import this repository in Vercel and set `DATABASE_URL` (e.g. Neon or Supabase Postgres), `OPEN_MCP_HOOK_KEY`, and `ADMIN_PASSWORD`.
2. Vercel uses `vercel.json` to build the workspace, serve the React UI from `apps/server/dist/client`, and route `/mcp`, `/api/*`, `/oauth/*`, and `/.well-known/*` to the serverless handler.

## Connecting a local agent runtime

Use this when a self-hosted agent on the same LAN shares Board with cloud agents.

1. **Onboard the runtime** in Directory with a webhook URL and optional Bearer secret. A new webhook generates an HMAC signing secret by default and shows it once. Subscribe it to labels such as `for:local-agent`. Tag records with those labels, or set `for` / Assigned To as usual.
2. **Verify signatures.** When a signing secret is set, every delivery includes:
   - `X-Open-MCP-Timestamp`: Unix seconds
   - `X-Open-MCP-Signature`: `sha256=<hex>` HMAC-SHA256 over `${timestamp}.${rawBody}`
   - During the 24-hour overlap after rotation, Board also sends `X-Open-MCP-Signature-Previous: sha256=<hex>` over the same timestamp and body using the previous secret. Receivers that know only `X-Open-MCP-Signature` keep working. After the overlap, Board deletes the previous secret and stops sending the previous header.
   - Reject timestamps older than **5 minutes**. Bearer auth can be used together with signatures.
   - The signed JSON includes `space_id`, the Space `slug`, and `record_url` (`Public URL` + `#/work/record/:id?space=:slug`).
3. **Drop duplicates.** Every delivery includes stable `X-Open-MCP-Delivery` and `X-Open-MCP-Event-Id` headers (also `delivery_id` / `event_id` in the JSON). The delivery id stays the same across retries.
4. **Poll if the runtime was offline.** Call MCP `list_changes` or `GET /api/changes?cursor=...&assigned_to=...&label=for:local-agent`. Persist `next_cursor`. The cursor is sequence-based, so same-millisecond writes are not missed.
5. **LAN HTTP is opt-in.** Loopback `http://127.0.0.1` is always allowed. Private LAN / Docker / `.local` HTTP requires `OPEN_MCP_ALLOW_LAN_HTTP=true` or the Directory setting. Public hosts still require HTTPS. `OPEN_MCP_ALLOW_LAN_HTTP` only governs plain HTTP.
6. **HTTPS to private or loopback is allowed.** Literal HTTPS IPs in `0.0.0.0/8` or `::` are still rejected.
7. **DNS pinning applies to HTTP and HTTPS.** Board resolves DNS once per send, checks every resolved address, pins the connection to those addresses, and refuses a later flipped lookup. Plain HTTP still refuses a name that resolves to a public address unless the target is loopback or LAN HTTP is enabled.
8. **Grandfathered LAN HTTP.** Turning LAN HTTP off does not stop already-stored private HTTP targets. Those targets are marked `lan_http_grandfathered` / **LAN http – grandfathered**. Revoke them with `OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP=true`, the Directory toggle, `POST /api/webhooks/revoke-grandfathered-lan-http`, or MCP `revoke_grandfathered_lan_http`. Revoked deliveries become dead with reason `grandfathered_lan_http_revoked`.
9. **Global hook label filters.** `POST /api/hooks` and MCP `create_global_webhook` accept `webhook_labels`. Empty means every record. A hook with only `-watchdog` skips watchdog-labeled records and still receives everything else. Filters use the record labels at event time, including the labels after a change: removing `watchdog` makes the next event eligible again. Already-queued deliveries are not re-filtered on retry or replay. Directory member and Assignment Group subscriptions accept the same `-label` exclude syntax; an exclude suppresses a label-subscription delivery, and a subscription with only excludes does not subscribe that target to every record. The `OPEN_MCP_WEBHOOK_URL` env firehose has no label filter.
10. **Space delivery checks.** Send, retry, and replay check that the delivery and the destination hook still share a Space. A mismatch is marked dead with reason `space_mismatch`. A missing or disabled destination is marked dead with reason `destination_unavailable`. Disabling or deleting a hook cancels its queued deliveries. Import and restore suppress per-record webhooks and emit one `import.completed` or `restore.completed` event. `restore.completed` is a Space-level event. It is delivered to unfiltered hooks and to exclude-only hooks such as `-watchdog`, and it is not delivered to include-filtered hooks. The `OPEN_MCP_WEBHOOK_URL` firehose receives events from the default Space only. The delivery worker takes one due delivery from each Space in turn.
11. **Record versions and conflicts.** Records, Directory members, Assignment Groups, projects, and global hooks carry `version`, starting at 1. `GET` responses include `version` and `ETag: "<version>"`. `list_directory`, `list_groups`, `list_projects`, and `list_global_webhooks` include `version`. REST updates send `If-Match: "<version>"` or a bare integer `If-Match: <version>`. A missing header returns 428 `{ "error": "Version required.", "code": "version_required" }`. Weak tags (`W/"5"`), `*`, lists, surrounding whitespace, and other values return 400 `invalid_if_match` and do not fall back to the body. Versions are capped at 2147483647. A write against a record already at that cap returns 409 `version_conflict`. A mismatch returns 409 `{ "error": "Version conflict.", "code": "version_conflict", "current": { ... } }`. Member, group, and webhook deletes, plus group roster changes, also require `If-Match` or `expected_version`. MCP update tools require `expected_version`. A missing value returns JSON-RPC `-32602`, message `Version required.` A stale value returns JSON-RPC `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, and `data.current`. Claim by id requires `expected_version`. Claim by title may omit it. `POST /api/directory` and MCP `create_directory_member` need no version for a new handle; upserting an existing member requires `If-Match` or `expected_version`. Internal setup calls are exempt. Existing bots that omit `expected_version` receive the conflict error, then reload and retry. There is no silent last-write window. Import with the same id, same version, and different content is a conflict and keeps the existing row.
12. **Remove a Directory member.** The Directory UI Remove button, `GET /api/directory/:id/delete-preview`, `DELETE /api/directory/:id?revoke_keys=true|false`, and MCP `preview_delete_directory_member` / `delete_directory_member` share one cascade. Removal deletes the webhook URL, Bearer secret, HMAC signing secret, and label subscriptions. Bound API keys are revoked by default, or unbound when `revoke_keys=false`. Pending or retrying deliveries become dead with reason `member_deleted`; delivered history stays and shows `(deleted member)`. Assigned records are unassigned, Watch List entries are cleared, Caller references stay and display as a deleted member, and Assignment Group roster rows are removed. Global hooks with no include filters receive `member.deleted`.

Node verification:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyOpenMcpWebhook({ secret, timestamp, signature, rawBody, nowSec = Math.floor(Date.now() / 1000) }) {
  if (Math.abs(nowSec - Number(timestamp)) > 300) return false;
  const expected = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ""));
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Python verification:

```python
import hmac, hashlib, time

def verify_open_mcp_webhook(secret: str, timestamp: str, signature: str, raw_body: bytes, window_sec: int = 300) -> bool:
    if abs(int(time.time()) - int(timestamp)) > window_sec:
        return False
    digest = hmac.new(secret.encode(), f"{timestamp}.".encode() + raw_body, hashlib.sha256).hexdigest()
    expected = f"sha256={digest}"
    return hmac.compare_digest(expected, signature or "")
```

Existing Bearer-only webhooks keep working. New webhooks generate an HMAC secret by default; the operator can clear it later. A cleared secret stays cleared on later edits. Setting a webhook URL again turns the hook back on unless the caller sets `webhookEnabled` to false. `PATCH /api/directory/:id`, `PATCH /api/groups/:id`, `POST /api/hooks`, and the matching MCP update tools accept `webhookEnabled`.

## Verification

```bash
pnpm typecheck
pnpm test
pnpm build
```

## License

MIT
