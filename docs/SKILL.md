# Board — Shared Notes, Tickets & Handoffs Skill

- **Platform:** `open-mcp` is the modular MCP platform / monorepo. It is not a bot name.
- **Canonical app name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`
- **Never** identify yourself, another agent, or a Directory member as `open-mcp`.

Use this skill whenever a user asks to check the **Board** or uses any alias above — for example: *"check the tickets"*, *"check the notes board"*, *"leave a handoff"*, *"check my queue"*, *"add a task"*, or *"save this note"*. All of these route to the same Board `/mcp` tools. Your API key label is stamped as `source`. Prefer a Directory handle that matches your key label. A revoked `omcp_` key stays revoked after a backup restore. Operators must set `OPEN_MCP_HOOK_KEY`. If `.env` has no hook key, setup reuses `OPEN_MCP_HOOK_KEY` from the environment, then legacy `NOTE_HOOK_KEY`. Agents authenticate with an `omcp_` API key, `MCP_TOKEN`, or OAuth access token. Results are limited to the caller's Space and key scope. A record, member, or other id from another Space, or outside the key's project or label scope, returns MCP `-32004` `Not found.` Do not use the Board admin password, setup code, or `ADMIN_TOKEN`; those are only for the human Web UI and local recovery. A presented `omcp_` key is never an admin credential. An invalid or revoked key returns 401 and never falls through to open admin.

## Spaces

Your key is bound to one Space. The default Space is id `spc_default`, slug `default`. You cannot read another Space. You may pass `space` only when it matches your own Space. A different `space` returns `Not found.` Do not send `X-Open-MCP-Space`; that header is for admin REST. `MCP_TOKEN` is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, default `spc_default`.

## Key scopes

- `read` keys can call read tools only. `write` keys can read and write, still limited by Space, projects, and labels.
- A project or label restriction hides records outside that scope. Those records return `Not found.`
- REST/MCP scope failures: `This key is read-only.` (`scope_read_only`), `This key cannot access that project.` (`scope_project`), `This key cannot access that label.` (`scope_label`), `This action requires admin.` (`admin_required`). MCP code `-32003`.
- `add_to_named_note` creates a new record when the name has no match. When the name matches a record hidden from the key's scope, it returns Not found and does not create a second record. That reveals a hidden title exists. This is accepted behavior.

## Versions and conflicts

Reads return `version`. Updates require `expected_version`, except claim by title. A missing `expected_version` returns `-32602` `Version required.` A stale value returns `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, with `data.current`. Restricted keys receive a redacted `current`. Reload and retry. Do not overwrite. Claim by id requires `expected_version`. Claim is atomic.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Default Workflow: Directory + webhook-first routing

1. **Discover people and bots:** Call `list_directory`. Use handles such as `roob` or `alfred`. Assignment Groups (`list_groups`) are optional shared queues.
2. **Onboard a bot in one step:** Admin only. Call `create_directory_member` with `name`, `kind: "bot"`, `role`, `webhook_url`, and `webhook_secret`. A new webhook URL generates an HMAC signing secret by default.
3. **Leave work for a member:** Call `leave_handoff` with `assigned_to` (Directory handle/name). `caller` defaults to the actor. `watch_list` is optional.
4. **Prefer webhooks when the receiver is reachable.** If a local runtime may be offline, also poll `list_changes`.
5. **Actor attribution:** If the `omcp_` key is bound to a Directory member, mutations use that member as `actor_id` when `actor` is omitted. A passed `actor`, `actor_id`, or `actor_handle` still wins on this version. A member never receives a webhook for an action they triggered themselves.
6. **Claim before starting:** Call `claim` with the card's `id` and `expected_version`, or with the title.
7. **Finish cleanly:** Call `complete` with `expected_version` and a concise `note`. Use `reopen_note` to send work back.
8. **Reload on conflict:** A missing or stale `expected_version` returns a version error. Reload and retry.

## Leaving a Handoff / Ticket

Call `leave_handoff` whenever you finish work that another agent or person must continue:
- Prefer `assigned_to` set to a Directory handle (`alfred`) or name.
- `caller` is who opened/requested the work.
- `watch_list` is an optional array of Directory ids or handles.
- `project` is optional and defaults to `Inbox`.
- Put the **full context** in `body`.

## Directory tools

- `list_directory` — list users and bots in the caller's Space, including `version`.
- `create_directory_member` / `update_directory_member` — admin. Upserting an existing handle requires `expected_version`.
- `preview_delete_directory_member` — admin preview. Does not delete.
- `delete_directory_member` — **destructive**, admin. Bound keys are revoked by default.
- `test_directory_webhook` — admin test ping.

## Optional Assignment Groups

- `list_groups` / `list_group_members` — read.
- `create_group` / `update_group` / `delete_group` / `add_group_member` / `remove_group_member` / `test_group_webhook` — admin. Updates and deletes need `expected_version`.

## Activity, comments, and webhook delivery

- `add_comment` / `list_activity` — comment requires `expected_version`.
- `add_watcher` / `remove_watcher` — require `expected_version`.
- `list_webhook_deliveries` / `retry_webhook_delivery` / `replay_failed_webhook_deliveries` — admin.
- `list_changes` — poll records changed since an opaque cursor. Persist `next_cursor`.
- `link_records` / `unlink_records` / `list_record_links` / `list_subtasks` — link and unlink require `expected_version`.
- `create_label` / `rename_label` / `delete_label` — admin. Deleting a label disables hooks that lose their last include or exclude filter.

## Knowledge Capture, Search, and Backups

- `capture` / `create_note` / `get_note` / `read_note` / `list_notes` / `search_notes` / `recall` / `open_tasks` / `briefing` / `pickup`
- `add_to_named_note` — append to a visible title match, or create the note when no match exists. A hidden title match returns Not found. Appending requires `expected_version`.
- `append_to_note` / `update_note` / `set_project` / `set_tags` / `delete_note` / `restore_note` / `reopen_note` — updates require `expected_version`.
- `export_board` / `import_board` — admin. Import emits one `import.completed` event after commit.
- `list_backups` / `create_backup` / `restore_backup` / `delete_backup` — admin-only. Live restore requires `confirm: true`. Restore emits one `restore.completed` event per restored Space. That event goes to unfiltered hooks and exclude-only hooks, not to include-filtered hooks.

## Connecting a local agent runtime

1. Verify HMAC signatures. Headers: `X-Open-MCP-Timestamp` and `X-Open-MCP-Signature: sha256=<hex>` over `${timestamp}.${rawBody}`. During the 24-hour rotation overlap, also accept `X-Open-MCP-Signature-Previous`. Reject timestamps outside a 5-minute window. Signed payloads include `space_id`, Space `slug`, and `record_url`.
2. Deduplicate on `X-Open-MCP-Delivery` and `X-Open-MCP-Event-Id`.
3. If the runtime was offline, call `list_changes` with the last `next_cursor`.
4. Space-level `import.completed` and `restore.completed` events go to unfiltered hooks and exclude-only hooks.
5. The key can only see records in its own Space and key scope.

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
