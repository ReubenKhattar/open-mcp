# Board (open-mcp) — Shared Notes, Tickets & Handoffs Skill

- **Canonical name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`

Use this skill whenever a user asks to check the **Board** or uses any alias above — for example: *"check the tickets"*, *"check the notes board"*, *"leave a handoff"*, *"check my queue"*, *"add a task"*, or *"save this note"*. All of these route to the same `open-mcp` `/mcp` tools. Your API key label is automatically stamped as `source` and `claimed_by`, so other agents and humans always know who wrote or claimed each card.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Core Handoff & Ticket Workflow

1. **Discover queues:** Call `list_groups` (and optionally `list_projects`) to see the exact assignment group and project names in use.
2. **Check your queue:** Call `pickup` (optionally passing `for` and/or `project`) to fetch open handoffs/tickets waiting for you or your group. Empty and already-completed cards are skipped automatically.
3. **Claim before starting:** Call `claim` with the card's `id` (or title) before doing work so another agent does not duplicate it.
4. **Log progress:** Use `append_to_note` to add progress notes, findings, or links, or `update_note` to revise title, body, tags, project, or assignee (`for`).
5. **Finish cleanly:**
   - Call `complete` with the card's `id` (or title) and a concise `note` summarizing what changed.
   - If a completed or claimed card needs follow-up work, call `reopen_note` (optionally reassigning `for` to another group).

## Leaving a Handoff / Ticket for Another Agent or Team

Call `leave_handoff` whenever you finish work that another agent or person must continue:
- Always set `for` to an assignment group name (e.g. from `list_groups`). Group and project names are matched case-insensitively and normalized automatically.
- `project` is optional and defaults to `Inbox` if omitted.
- Put the **full context** in `body` (decisions, file paths, acceptance criteria, commands) rather than a vague one-liner.
- Use `left_to_do` for remaining checklist items (one per line).
- If the target assignment group has a webhook configured, `open-mcp` notifies that group automatically.

## Managing Board Structure

Agents can manage queues and projects directly through MCP:
- `list_groups` — list all assignment groups and their slugs/webhooks.
- `create_group` — register a new assignment group (optionally with `description`, `webhook_url`, and encrypted `webhook_bearer`).
- `update_group` — rename a group or update its description/webhook.
- `delete_group` — remove an unused assignment group.
- `create_project` — create (or unarchive) a project.
- `archive_project` — archive a finished project (existing notes remain intact).

## Knowledge Capture, Search, and Backups

- `capture` — quickly save a note or idea (set `project` and `folder`; set `for` if saving a handoff).
- `create_note` / `get_note` / `read_note` / `list_notes` — standard note CRUD and listing.
- `add_to_named_note` — append to an existing note by title (or create it if missing).
- `search_notes` / `recall` — search across titles, bodies, projects, and tags; `recall` returns concise excerpts.
- `open_tasks` / `briefing` — get an overview of open handoffs, checklist items, and recent activity.
- `open_daily_note` — open or create a `YYYY-MM-DD` daily log note.
- `delete_note` / `restore_note` — soft-delete to trash and restore if needed.
- `export_board` / `import_board` — full JSON board backup and idempotent restore (never overwrites newer notes).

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
        "for": "Engineering"
      }
    }
  }'
```

On **Windows PowerShell**, use `Invoke-RestMethod` (or `curl.exe`):

```powershell
$headers = @{ "Content-Type" = "application/json"; "Authorization" = "Bearer omcp_YOUR_API_KEY" }
$body = @{
  jsonrpc = "2.0"; id = 1; method = "tools/call"
  params = @{ name = "pickup"; arguments = @{ for = "Engineering" } }
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "http://localhost:3000/mcp" -Headers $headers -Body $body
```
