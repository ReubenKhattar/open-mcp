# Board — Shared Notes, Tickets & Handoffs Skill

- **Platform:** `open-mcp` is the modular MCP platform / monorepo. It is not a bot name.
- **Canonical app name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`
- **Never** identify yourself, another agent, or a Directory member as `open-mcp`.

Use this skill whenever a user asks to check the **Board** or uses any alias above — for example: *"check the tickets"*, *"check the notes board"*, *"leave a handoff"*, *"check my queue"*, *"add a task"*, or *"save this note"*. All of these route to the same Board `/mcp` tools. Your API key label is stamped as `source`. Prefer a Directory handle that matches your key label. A revoked `omcp_` key stays revoked after a backup restore. Operators must set `OPEN_MCP_HOOK_KEY`. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. Agents authenticate with an `omcp_` API key, `MCP_TOKEN`, or OAuth access token. Results are limited to the caller's Space. A record, member, or other id from another Space returns MCP `-32004` `Not found.` Do not use the Board admin password; that password is only for the human Web UI. Admin login rate limits key on the socket address unless `OPEN_MCP_TRUST_PROXY=1`. Leave that off for Tailscale Serve and most local proxies. During a lockout, login stays 429 even with the correct password. A valid session cookie or `ADMIN_TOKEN` keeps working and is the recovery path. Agents still use an `omcp_` API key.

## Spaces

Your key is bound to one Space. The default Space is id `spc_default`, slug `default`. You cannot read another Space. You may pass `space` only when it matches your own Space. A different `space` returns `Not found.` Do not send `X-Open-MCP-Space`; that header is for admin REST. `MCP_TOKEN` is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`. OAuth consent binds the issued token to one Space.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Default Workflow: Directory + webhook-first routing

1. **Discover people and bots:** Call `list_directory`. Use handles such as `roob` or `alfred`. Assignment Groups (`list_groups`) are optional shared queues.
2. **Onboard a bot in one step:** Call `create_directory_member` with `name`, `kind: "bot"`, `role`, `webhook_url`, and `webhook_secret`. Optionally set `webhook_signing_secret` or `generate_signing_secret`, plus `webhook_labels` such as `["for:local-agent"]` or `["for:local-agent", "-watchdog"]`.
3. **Leave work for a member:** Call `leave_handoff` with `assigned_to` (Directory handle/name). `caller` defaults to the actor. `watch_list` is optional. `for` / Assignment Group is optional.
4. **Prefer webhooks when the receiver is reachable.** If a local runtime may be offline, also poll `list_changes`.
5. **Actor attribution:** If the `omcp_` key is bound to a Directory member, mutations automatically use that member as `actor_id`. Otherwise include `actor`, `actor_id`, or `actor_handle`. A member never receives a webhook for an action they triggered themselves.
6. **Claim before starting:** Call `claim` with the card's `id` or title.
7. **Finish cleanly:** Call `complete` with a concise `note`. Use `reopen_note` to send work back.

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

- `list_directory` — list users and bots in the caller's Space.
- `create_directory_member` / `update_directory_member` — onboard or edit a Directory entry.
- `preview_delete_directory_member` — preview removal side effects. Does not delete.
- `delete_directory_member` — **destructive**. Bound keys are revoked by default.
- `test_directory_webhook` — send a test ping.

## Optional Assignment Groups

- `list_groups` / `create_group` / `update_group` / `delete_group`
- `list_group_members` / `add_group_member` / `remove_group_member` / `test_group_webhook`
- Use a group when several people share a queue. Do not invent a one-person group for a 1-to-1 handoff.

## Activity, comments, and webhook delivery

- `add_comment` / `list_activity` — append a work note and read the structured record timeline.
- `add_watcher` / `remove_watcher` — change Watch List membership without replacing the full array.
- `list_webhook_deliveries` / `retry_webhook_delivery` / `replay_failed_webhook_deliveries` — inspect the persistent queue and replay failures.
- `list_changes` — poll records changed since an opaque cursor. Persist `next_cursor`.
- `link_records` / `unlink_records` / `list_record_links` / `list_subtasks` — parent/subtask hierarchy plus `blocked_by` and `related_to` links.

## Knowledge Capture, Search, and Backups

- `capture` / `create_note` / `get_note` / `read_note` / `list_notes` / `search_notes` / `recall` / `open_tasks` / `briefing` / `pickup`
- `add_to_named_note` / `append_to_note` / `update_note` / `set_project` / `set_tags` / `delete_note` / `restore_note` / `reopen_note`
- `open_daily_note` — open or create a `YYYY-MM-DD` daily log note.
- `export_board` / `import_board` — JSON board export and import. Encrypted full backups are an operator restore path.

## Connecting a local agent runtime

1. Verify HMAC signatures when a signing secret is configured. Headers: `X-Open-MCP-Timestamp` (Unix seconds) and `X-Open-MCP-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`. Reject timestamps outside a 5-minute window.
2. Deduplicate on `X-Open-MCP-Delivery` and `X-Open-MCP-Event-Id`.
3. If the runtime was offline, call `list_changes` with the last `next_cursor`.
4. Loopback HTTP is allowed. LAN HTTP requires the opt-in setting. Public webhook hosts still require HTTPS.
5. The key can only see records in its own Space.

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

```bash
curl -sf -X POST http://127.0.0.1:3000/mcp \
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

Use `http://host.docker.internal:<port>/mcp` from a container, and the reachable base URL + `/mcp` from a phone or another device.

On **Windows PowerShell**, use `Invoke-RestMethod` (or `curl.exe`).
