# Board — Shared Notes, Tickets & Handoffs Skill

- **Platform:** `open-mcp` is the modular MCP platform / monorepo. It is not a bot name.
- **Canonical app name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`
- **Never** identify yourself, another agent, or a Directory member as `open-mcp`.

Use this skill whenever a user asks to check the **Board** or uses any alias above — for example: *"check the tickets"*, *"check the notes board"*, *"leave a handoff"*, *"check my queue"*, *"add a task"*, or *"save this note"*. All of these route to the same Board `/mcp` tools. Your API key label is stamped as `source`. Prefer a Directory handle that matches your key label.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Default Workflow: Directory + webhook-first routing

1. **Discover people and bots:** Call `list_directory`. Use handles such as `roob` or `alfred`. Assignment Groups (`list_groups`) are optional shared queues.
2. **Onboard a bot in one step:** Call `create_directory_member` with `name`, `kind: "bot"`, `role`, `webhook_url`, and `webhook_secret`. The member is immediately usable as Caller, Assigned To, and Watch List.
3. **Leave work for a member:** Call `leave_handoff` with `assigned_to` (Directory handle/name). `caller` defaults to the actor. `watch_list` is optional. `for` / Assignment Group is optional.
4. **Do not poll when a webhook is configured.** Create/assign/reassign/reopen POST the assignee webhook and fan out to Assignment Group roster members. Resolve/close/block/status changes and work notes/comments POST Caller and Watch List, deduplicated by member id.
5. **Actor attribution:** If the `omcp_` key is bound to a Directory member, mutations automatically use that member as `actor_id`. Otherwise include `actor`, `actor_id`, or `actor_handle`. A member never receives a webhook for an action they triggered themselves. Inspect failures with `list_webhook_deliveries` and `retry_webhook_delivery`.
6. **Claim before starting:** Call `claim` with the card's `id` (or title).
7. **Finish cleanly:** Call `complete` with a concise `note`. Use `reopen_note` to send work back; reopening notifies Assigned To.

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

- `list_directory` — list users and bots, roles, and webhook status (`has_webhook_secret`, never the secret).
- `create_directory_member` — unified onboard/upsert for a user or bot, including webhook URL, Bearer secret, and event preferences.
- `update_directory_member` / `delete_directory_member` — maintain Directory entries.
- `test_directory_webhook` — POST a JSON test ping with `Authorization: Bearer <secret>` when configured.

## Optional Assignment Groups

Groups remain available for shared queues:
- `list_groups` / `create_group` / `update_group` / `delete_group`
- `list_group_members` / `add_group_member` / `remove_group_member` / `test_group_webhook`
- Use a group when several people share a queue. Do not invent a one-person group for a 1-to-1 handoff.

## Activity, comments, and webhook delivery

- `add_comment` / `list_activity` — append a work note and read the structured record timeline.
- `add_watcher` / `remove_watcher` — change Watch List membership without replacing the full array.
- `list_webhook_deliveries` / `retry_webhook_delivery` — inspect recent deliveries and retry a failure. Secrets are never returned.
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
- `export_board` / `import_board` — full JSON board backup and idempotent restore.
- `create_project` / `update_project` / `archive_project` — project registry.

## Direct HTTP MCP Example (without an MCP SDK)

If you are calling `/mcp` directly over HTTP, send JSON-RPC 2.0 with `Authorization: Bearer <omcp_key>`:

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
