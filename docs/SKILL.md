# Board — Shared Notes, Tickets & Handoffs Skill

- **Platform:** `open-mcp` is the modular MCP platform / monorepo. It is not a bot name.
- **Canonical app name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`
- **Never** identify yourself, another agent, or a Directory member as `open-mcp`.

Operators reset the current Space from Settings by typing that Space's current name. `POST /api/board/reset` with `scope=space` needs an admin session, a matching `Origin`, and `X-Open-MCP-Space` (id or slug). A Board reset uses `scope=board` and confirm `RESET`, and does not require a Space header. The response includes an opaque backup name, never a filesystem path. Reset is not an MCP tool.

`GET /api/board/export?scope=space` needs `X-Open-MCP-Space`. `GET /api/board/export?scope=board` does not. Both return JSON that a browser can save with `fetch` and a blob.

Use this skill whenever a user asks to check the **Board** or uses any alias above — for example: *"check the tickets"*, *"check the notes board"*, *"leave a handoff"*, *"check my queue"*, *"add a task"*, or *"save this note"*. All of these route to the same Board `/mcp` tools. Your API key label is stamped as `source`. Prefer a Directory handle that matches your key label. A revoked `omcp_` key stays revoked after a backup restore. Rotating a key returns `oldKeyStillActive: true`, the old key id and prefix, and the message "old key still active, revoke it when clients are switched". The old secret is never returned. Operators must set `OPEN_MCP_HOOK_KEY`; setup generates it when it is missing. Agents authenticate with an `omcp_` API key or OAuth access token. Results are limited to the caller's Space and key scope. Title lookup only matches records the key can see; a hidden title match returns not found. A record, member, or other id from another Space returns not found. Do not use the Board admin password, setup code, or `ADMIN_TOKEN`; those are only for the human Web UI and local recovery. Admin login rate limits key on the socket address unless `OPEN_MCP_TRUST_PROXY=1` and the socket peer is loopback. `X-Forwarded-Host` follows the same rule. Tailscale Serve needs that flag. When both headers are present, `Tailscale-User-Login` wins over `X-Forwarded-For`. Login and setup-code failures use separate buckets. During a lockout, login stays 429 even with the correct password. A valid session cookie or `ADMIN_TOKEN` keeps working. A session cookie plus an invalid machine header returns 401. Operators recover a forgotten UI password by stopping the server and running `pnpm run admin:recover` on the machine that holds the data directory. On Windows, stop the Board process first. Agents still use an `omcp_` API key.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Default Workflow: Directory + webhook-first routing

1. **Discover people and bots:** Call `list_directory`. Use handles such as `roob` or `alfred`. Assignment Groups (`list_groups`) are optional shared queues.
2. **Onboard a bot in one step:** Call `create_directory_member` with `name`, `kind: "bot"`, `role`, `webhook_url`, and `webhook_secret`. A new webhook URL generates an HMAC signing secret by default and returns it once. Optionally set `webhook_signing_secret`, plus `webhook_labels` such as `["for:local-agent"]` or `["for:local-agent", "-watchdog"]`. The member is immediately usable as Caller, Assigned To, and Watch List.
3. **Leave work for a member:** Call `leave_handoff` with `assigned_to` (Directory handle/name). `caller` defaults to the actor. `watch_list` is optional. `for` / Assignment Group is optional. Add tags such as `for:local-agent` when a label-subscribed runtime should also receive the event.
4. **Prefer webhooks when the receiver is reachable.** Create/assign/reassign/reopen POST the assignee webhook and fan out to Assignment Group roster members and label subscribers. Resolve/close/block/status changes and work notes/comments POST Caller and Watch List. A target matching multiple routes gets one delivery per event. If a local runtime may be offline, also poll `list_changes`.
5. **Actor attribution:** If the `omcp_` key is bound to a Directory member, mutations automatically use that member as `actor_id`. A bound key may not pass an explicit `actor`, `actor_id`, or `actor_handle` other than its own member. That override returns HTTP 403 or MCP `-32003` with `actor_override_forbidden`. Only admin credentials can act as another member. An unbound key still includes `actor`, `actor_id`, or `actor_handle`. A member never receives a webhook for an action they triggered themselves. Inspect the queue with `list_webhook_deliveries`, `retry_webhook_delivery`, and `replay_failed_webhook_deliveries`.
6. **Claim before starting:** Call `claim` with the card's `id` (or title). If the key is bound to a Directory member, `claim` uses that member when `actor` is omitted. A bound key that names a different actor is rejected with `actor_override_forbidden`. An unbound key must pass `actor`, `actor_id`, or `actor_handle`. Claim by id requires `expected_version` from `get_note` or `read_note`. Claim by title may omit `expected_version`; the atomic claim still decides the winner.
7. **Finish cleanly:** Call `complete` with a concise `note` and the current `expected_version`. Use `reopen_note` to send work back; reopening notifies Assigned To.
8. **Reload on conflict:** Records, members, groups, projects, and hooks carry `version`, starting at 1. `list_directory`, `list_groups`, `list_projects`, and `list_global_webhooks` include `version`. MCP update tools require `expected_version`. A missing `expected_version` (except claim by title) returns JSON-RPC `-32602` with message `Version required.` A stale `expected_version` returns JSON-RPC `-32009` with message `Version conflict: current version is <n>. Reload and retry.` and `data.current`. Existing bots that omit `expected_version` must reload the record and retry. REST mutations send `If-Match: "<version>"` or `If-Match: <version>`. A missing header returns 428 `version_required`. Weak tags (`W/"5"`), `*`, lists, surrounding whitespace, and other values return 400 `invalid_if_match`. A mismatch returns 409 `version_conflict` with the current entity. Deletes and group roster changes also require the current version. Comments, appends, watchers, links, and unlinks bump the record version. Unlink bumps both records. Project rename bumps every affected record. `create_directory_member` needs no version for a new handle; upserting an existing handle requires `expected_version`.

## Leaving a Handoff / Ticket

Call `leave_handoff` whenever you finish work that another agent or person must continue:
- Prefer `assigned_to` set to a Directory handle (`alfred`) or name.
- `caller` is who opened/requested the work.
- `watch_list` is an optional array of Directory ids or handles.
- `for` may still name an optional Assignment Group, or a Directory member for backwards compatibility.
- `project` is optional and defaults to `Inbox`.
- Put the **full context** in `body`.
- Use `left_to_do` for remaining checklist items.

## Directory tools

- `list_directory` — list users and bots, roles, webhook status, label subscriptions, and `version` (`has_webhook_secret` / `has_webhook_signing_secret`, never the secrets).
- `create_directory_member` — unified onboard/upsert for a user or bot, including webhook URL, Bearer secret, HMAC signing secret, label subscriptions, and event preferences. A new handle needs no version. Upserting an existing handle requires `expected_version`.
- `update_directory_member` — edit a Directory entry.
- `preview_delete_directory_member` — preview removal side effects (webhook secrets, bound keys, pending deliveries, assigned records, caller/watch-list references, groups). Does not delete.
- `delete_directory_member` — **destructive**. Remove a user or bot by `id` or `handle`. Deletes webhook URL, Bearer secret, HMAC signing secret, and label subscriptions. `revoke_keys` defaults to true (unbind with `revoke_keys: false`). Pending/retrying deliveries become dead with reason `member_deleted`. Assigned records are unassigned, Watch List entries are cleared, Caller references stay and display as a deleted member, and Assignment Group roster rows are removed. Records are kept. Global hooks receive `member.deleted`.
- `test_directory_webhook` — POST a JSON test ping with `Authorization: Bearer <secret>` when configured. Signed targets also receive timestamp and signature headers.

## Optional Assignment Groups

Groups remain available for shared queues:
- `list_groups` / `create_group` / `update_group` / `delete_group`
- `list_group_members` / `add_group_member` / `remove_group_member` / `test_group_webhook`
- Use a group when several people share a queue. Do not invent a one-person group for a 1-to-1 handoff.

## Activity, comments, and webhook delivery

- `add_comment` / `list_activity` — append a work note and read the structured record timeline.
- `add_watcher` / `remove_watcher` — change Watch List membership without replacing the full array.
- `list_webhook_deliveries` / `retry_webhook_delivery` / `replay_failed_webhook_deliveries` — inspect the persistent queue (`pending`, `retrying`, `held`, `delivered`, `dead`) and replay failures. Retry and replay check that the delivery and destination still share a Space. Secrets are never returned.
- `list_changes` — poll records changed since an opaque sequence cursor. Filter with `assigned_to`, `label`, and optional `group`. Persist `next_cursor`.
- `revoke_grandfathered_lan_http` — stop grandfathered LAN HTTP deliveries and dead-letter their pending queue items.
- `update_project` — rename a project or edit its description.
- `list_global_webhooks` / `create_global_webhook` / `delete_global_webhook` / `test_global_webhook` — manage the optional firehose. Secrets are never returned.
- `link_records` / `unlink_records` / `list_record_links` / `list_subtasks` — parent/subtask hierarchy plus `blocked_by` and `related_to` links. Self-links and `blocked_by` cycles are rejected. Completing a blocker writes activity on dependents.
- `create_note` / `update_note` accept optional `parent_id`, `due_at`, `sla_at`, `blocked_by`, and `related_to`.
- `sweep_overdue` — escalate overdue records once (`escalated` webhook). Already-escalated records are skipped.

## Knowledge Capture, Search, and Backups

- `capture` — quickly save a note or idea (set `assigned_to` if saving a handoff).
- `create_note` / `get_note` / `read_note` / `list_notes` — standard note CRUD. Filter with `assigned_to` or `caller`.
- `add_to_named_note` / `append_to_note` — work notes notify Caller and Watch List.
- `search_notes` / `recall` — search across titles, bodies, projects, people, and tags.
- `open_tasks` / `briefing` — overview of open handoffs, checklist items, and recent activity.
- `open_daily_note` — open or create a `YYYY-MM-DD` daily log note.
- `delete_note` / `restore_note` — soft-delete to trash and restore if needed.
- `export_board` / `import_board` — full JSON board backup and idempotent restore. Import suppresses per-record webhooks and emits one `import.completed` event.
- `list_backups` / `create_backup` / `restore_backup` / `delete_backup` — admin-only encrypted backups. These tools require `ADMIN_TOKEN`. An `omcp_` key cannot list or restore backups. Live restore requires `confirm: true`. Restore suppresses per-record webhooks and emits one `restore.completed` event per restored Space after commit. `restore.completed` is a Space-level event delivered to unfiltered hooks and exclude-only hooks such as `-watchdog`, not to include-filtered hooks. A failed restore emits nothing. Operators can also run `pnpm run backup` for an on-demand encrypted snapshot.
- `create_project` / `update_project` / `archive_project` — project registry.

## Connecting a local agent runtime

1. Verify HMAC signatures when a signing secret is configured. Headers: `X-Open-MCP-Timestamp` (Unix seconds) and `X-Open-MCP-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`. During the 24-hour rotation overlap, also accept `X-Open-MCP-Signature-Previous: sha256=<hex>` over the same timestamp and body. Reject timestamps outside a 5-minute window. Bearer auth can be combined with signatures. Signed payloads include `space_id`, Space `slug`, and `record_url`.
2. Deduplicate on `X-Open-MCP-Delivery` (stable across retries) and `X-Open-MCP-Event-Id`. The same ids are in the JSON body as `delivery_id` and `event_id`.
3. Subscribe the Directory member or group to labels such as `for:local-agent` and tag records accordingly.
4. If the runtime was offline, call `list_changes` with the last `next_cursor`. Delivery is at-least-once.
5. Loopback HTTP is allowed. LAN / Docker / `.local` HTTP requires the opt-in LAN HTTP setting. Public webhook hosts still require HTTPS. `OPEN_MCP_ALLOW_LAN_HTTP` only governs plain HTTP.
6. HTTPS to private or loopback addresses is allowed. Board resolves HTTP and HTTPS hostnames once, checks every resolved address, and pins the connection to those addresses. Literal HTTPS IPs in `0.0.0.0/8` or `::` are still rejected.
7. Plain HTTP sends resolve DNS once and pin the validated addresses.
8. Turning LAN HTTP off leaves already-stored private HTTP targets working and marks them `lan_http_grandfathered`. Call `revoke_grandfathered_lan_http` to stop those deliveries; they become dead with reason `grandfathered_lan_http_revoked`.
9. Optional global firehose hooks can filter labels. `create_global_webhook` with `webhook_labels: ["-watchdog"]` skips watchdog chatter and still receives every other record. Includes such as `for:alfred` fire only when the record has that label. Excludes win. Filters use the labels on the record at event time, so removing an excluded label makes the next event eligible. Retries and replays send the already-queued delivery and do not re-apply the filter. Member and group `webhook_labels` accept the same `-label` exclude syntax to suppress a label subscription. Space-level `import.completed` and `restore.completed` events go to unfiltered hooks and exclude-only hooks, not to include-filtered hooks.

Node:

```js
import { createHmac, timingSafeEqual } from "node:crypto";
function verifyOpenMcpWebhook({ secret, timestamp, signature, rawBody }) {
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const expected = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ""));
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Python:

```python
import hmac, hashlib, time
def verify_open_mcp_webhook(secret, timestamp, signature, raw_body):
    if abs(int(time.time()) - int(timestamp)) > 300:
        return False
    digest = hmac.new(secret.encode(), f"{timestamp}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(f"sha256={digest}", signature or "")
```

## Direct HTTP MCP Example (without an MCP SDK)

Operators can mint that key in first run or Connect. Board shows the secret once, then the client snippet and a connection test. If you are calling `/mcp` or a Board REST route directly over HTTP, send JSON-RPC 2.0 or the REST request with `Authorization: Bearer <omcp_key>`. `X-API-Key: <omcp_key>` is accepted on both `/mcp` and REST, with the same key scope and role rules as Bearer:

```bash
curl -sf -X POST http://localhost:3000/mcp \
  -H "content-type: application/json" \
  -H "authorization: Bearer omcp_YOUR_API_KEY" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "leave_handoff",
      "arguments": {
        "title": "Review API schema",
        "body": "Updated response pagination fields; ready for review.",
        "assigned_to": "alfred",
        "caller": "roob",
        "actor": "roob"
      }
    }
  }'
```

On **Windows PowerShell**, use `Invoke-RestMethod` (or `curl.exe`):

```powershell
$headers = @{ "Content-Type" = "application/json"; "Authorization" = "Bearer omcp_YOUR_API_KEY" }
$body = @{
  jsonrpc = "2.0"; id = 1; method = "tools/call"
  params = @{ name = "pickup"; arguments = @{ assigned_to = "alfred" } }
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" -Headers $headers -Body $body
```
