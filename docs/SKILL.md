# Board — Shared Notes, Tickets & Handoffs Skill

- **Platform:** `open-mcp` is the modular MCP platform / monorepo. It is not a bot name.
- **Canonical app name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`
- **Never** identify yourself, another agent, or a Directory member as `open-mcp`.

Use this skill whenever a user asks to check the **Board** or uses any alias above — for example: *"check the tickets"*, *"check the notes board"*, *"leave a handoff"*, *"check my queue"*, *"add a task"*, or *"save this note"*. All of these route to the same Board `/mcp` tools. Your API key label is stamped as `source`. Prefer a Directory handle that matches your key label. A revoked `omcp_` key stays revoked after a backup restore. Operators must set `OPEN_MCP_HOOK_KEY`. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the environment, then legacy `NOTE_HOOK_KEY`, and generates a key only when none of those exist. Agents authenticate with an `omcp_` API key, `MCP_TOKEN`, or OAuth access token. Do not use the Board admin password; that password is only for the human Web UI.

## Spaces

Your key is bound to one Space. Results are limited to that Space. The default Space is id `spc_default`, slug `default`. You cannot read another Space. An id from another Space returns MCP `-32004` `Not found.` Do not send `X-Open-MCP-Space`; that header is for admin REST. Admin MCP calls use `ADMIN_TOKEN` and the `space` argument. A normal key that passes a different `space` receives `Not found.` `MCP_TOKEN` is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`, and behaves like a write key for that Space.

## Key scopes and errors

- `read` keys can call read tools only. `write` keys can read and write, still limited by Space, projects, and labels.
- A project or label restriction hides records outside that scope. Those records return `Not found.`, including on a conflict.
- REST/MCP scope failures: `This key is read-only.` (`scope_read_only`), `This key cannot access that project.` (`scope_project`), `This key cannot access that label.` (`scope_label`), `This action requires admin.` (`admin_required`). MCP code `-32003`.
- Export, import, purge, delivery log, global hooks, member delete, webhook tests, and overdue sweep are admin-only.
- Rate limit: MCP `-32029`, message `Rate limit exceeded. Retry after <n> seconds.`, `data.retry_after`. Defaults: 120 requests per minute per key, 600 per minute per Space.

## Versions and conflicts

Reads return `version`. Updates require `expected_version`, except claim by title. A stale or omitted version returns `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, with `data.current`. Reload and retry. Do not overwrite. Claim by id requires `expected_version`. Claim is atomic: the loser receives the conflict with the current assignee. A second claim by the same actor succeeds.

## Time zones, pagination, and due dates

Board has one IANA timezone. Date-only values are `YYYY-MM-DD`. Responses include the UTC instant, the Board timezone, `due_date_only`, and `due_on`. Display `due_on` when `due_date_only` is true. Lists use cursor pagination, 50 rows per page. Persist `next_cursor`. The cursor includes the Space.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Default Workflow: Directory + webhook-first routing

1. **Discover people and bots:** Call `list_directory`. Use handles such as `roob` or `alfred`. Assignment Groups (`list_groups`) are optional shared queues.
2. **Onboard a bot in one step:** Admin only. Call `create_directory_member` with `name`, `kind: "bot"`, `role`, `webhook_url`, and `webhook_secret`. Optionally set `webhook_signing_secret` or `generate_signing_secret`, plus `webhook_labels` such as `["for:local-agent"]` or `["for:local-agent", "-watchdog"]`.
3. **Leave work for a member:** Call `leave_handoff` with `assigned_to` (Directory handle/name). `caller` defaults to the actor. `watch_list` is optional. `for` / Assignment Group is optional.
4. **Prefer webhooks when the receiver is reachable.** If a local runtime may be offline, also poll `list_changes`.
5. **Actor attribution:** If the `omcp_` key is bound to a Directory member, mutations automatically use that member as `actor_id`. Otherwise include `actor`, `actor_id`, or `actor_handle`. A member never receives a webhook for an action they triggered themselves.
6. **Claim before starting:** Call `claim` with the card's `id` and `expected_version`, or with the title.
7. **Finish cleanly:** Call `complete` with `expected_version` and a concise `note`. Use `reopen_note` to send work back.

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
- `create_directory_member` / `update_directory_member` — admin. Pass `expected_version` on update.
- `preview_delete_directory_member` — admin preview. Does not delete.
- `delete_directory_member` — **destructive**, admin. Bound keys are revoked by default.
- `test_directory_webhook` — admin test ping.

## Optional Assignment Groups

- `list_groups` / `list_group_members` — read.
- `create_group` / `update_group` / `delete_group` / `add_group_member` / `remove_group_member` / `test_group_webhook` — admin. Updates need `expected_version`.

## Activity, comments, and webhook delivery

- `add_comment` / `list_activity` — comment requires `expected_version`.
- `add_watcher` / `remove_watcher` — require `expected_version`.
- `list_webhook_deliveries` / `retry_webhook_delivery` / `replay_failed_webhook_deliveries` — admin.
- `list_changes` — poll records changed since an opaque cursor. Persist `next_cursor`.
- `link_records` / `unlink_records` / `list_record_links` / `list_subtasks` — link and unlink require `expected_version`.

## Knowledge Capture, Search, and Backups

- `capture` / `create_note` / `get_note` / `read_note` / `list_notes` / `search_notes` / `recall` / `open_tasks` / `briefing` / `pickup`
- `add_to_named_note` / `append_to_note` / `update_note` / `set_project` / `set_tags` / `delete_note` / `restore_note` / `reopen_note` — updates require `expected_version`.
- `open_daily_note` — uses the Board timezone for the current calendar day.
- `export_board` / `import_board` — admin. Public exports are redacted. Encrypted full backups are an operator restore path, not an agent export.

## Connecting a local agent runtime

1. Verify HMAC signatures. Headers: `X-Open-MCP-Timestamp` (Unix seconds) and `X-Open-MCP-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`. During the 24-hour rotation overlap, Board also sends `X-Open-MCP-Signature-Previous` with the previous secret. Accept either header. Reject timestamps outside a 5-minute window.
2. Deduplicate on `X-Open-MCP-Delivery` and `X-Open-MCP-Event-Id`.
3. Read `space_id`, Space `slug`, and `record_url` from the payload. `record_url` is Public URL plus `#/work/record/:id?space=:slug`.
4. If the runtime was offline, call `list_changes` with the last `next_cursor`.
5. Loopback HTTP is allowed. LAN HTTP requires the opt-in setting. Public webhook hosts still require HTTPS.

Node:

```js
import { createHmac, timingSafeEqual } from "node:crypto";
function verifyOpenMcpWebhook({ secret, previousSecret, timestamp, signature, previousSignature, rawBody }) {
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const matches = (key, header) => {
    if (!key || !header) return false;
    const expected = "sha256=" + createHmac("sha256", key).update(`${timestamp}.${rawBody}`).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(String(header));
    return a.length === b.length && timingSafeEqual(a, b);
  };
  return matches(secret, signature) || matches(previousSecret, previousSignature) || matches(previousSecret, signature);
}
```

Python:

```python
import hmac, hashlib, time
def verify_open_mcp_webhook(secret, timestamp, signature, raw_body, previous_secret=None, previous_signature=None):
    if abs(int(time.time()) - int(timestamp)) > 300:
        return False
    def matches(key, header):
        if not key or not header:
            return False
        digest = hmac.new(key.encode(), f"{timestamp}.".encode() + raw_body, hashlib.sha256).hexdigest()
        return hmac.compare_digest(f"sha256={digest}", header)
    return matches(secret, signature) or matches(previous_secret, previous_signature) or matches(previous_secret, signature)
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

Use `http://host.docker.internal:<port>/mcp` from a container, and Public URL + `/mcp` from a phone or another device.

On **Windows PowerShell**, use `Invoke-RestMethod` (or `curl.exe`).
