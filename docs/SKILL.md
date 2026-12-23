# open-mcp Notes & Handoffs Skill

Use this skill when working with an `open-mcp` server connected via MCP (`/mcp`). Your API key label is automatically stamped as `source` and `claimed_by`, so other agents and humans always know who wrote or claimed each card.

## Core Handoff Workflow

1. **Discover queues:** Call `list_groups` (and optionally `list_projects`) to see the exact assignment group and project names in use.
2. **Check your queue:** Call `pickup` (optionally passing `for` and/or `project`) to fetch open handoffs waiting for you or your group. Empty and already-completed cards are skipped automatically.
3. **Claim before starting:** Call `claim` with the card's `id` (or title) before doing work so another agent does not duplicate it.
4. **Log progress:** Use `append_to_note` to add progress notes, findings, or links, or `update_note` to revise title, body, tags, project, or assignee (`for`).
5. **Finish cleanly:**
   - Call `complete` with the card's `id` (or title) and a concise `note` summarizing what changed.
   - If a completed or claimed card needs follow-up work, call `reopen_note` (optionally reassigning `for` to another group).

## Leaving a Handoff for Another Agent or Team

Call `leave_handoff` whenever you finish work that another agent or person must continue:
- Always set `for` to an assignment group name (e.g. from `list_groups`). Group and project names are matched case-insensitively and normalized automatically.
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
