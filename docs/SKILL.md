# Board — Shared Notes, Tickets & Handoffs Skill

- **Platform:** `open-mcp` is the modular MCP platform / monorepo. It is not a bot name.
- **Canonical app name:** `Board` (configurable via `OPEN_MCP_APP_NAME`, displayed as `open-mcp · Board`)
- **Aliases:** `board`, `notes`, `notes board`, `tickets`, `ticket board`, `tasks`, `handoffs`, `queue`
- **Never** identify yourself, another agent, or a Directory member as `open-mcp`.

Use this skill whenever a user asks to check the **Board** or uses any alias above. All of these route to the same Board `/mcp` tools. Your API key label is stamped as `source`. Prefer a Directory handle that matches your key label. Authenticate with `Authorization: Bearer <omcp_ key>` or `X-API-Key: <omcp_ key>`. Both headers use the same Space and scope rules. Results are limited to the caller's Space and key scope. A hidden or foreign id returns MCP `-32004` `Not found.` Do not use the Board admin password, setup code, or `ADMIN_TOKEN`.

## First run
Agents do not run first-run setup. An operator who needs the guided setup again stops the server and runs `pnpm run admin:reset-first-run` on Windows PowerShell, macOS, Linux, or Docker. The command prints the resolved data directory, uses the same directory as the server from any working directory, and refuses a missing or unmigrated database. Restart the server and open the Board (sign in first if admin auth is on). The first-run screen opens. `OPEN_MCP_RESET_FIRST_RUN=1` does the same reset on the next start. **Unset `OPEN_MCP_RESET_FIRST_RUN` after that start.** The reset does not change records, keys, or the admin password. If a password already exists, first run skips the password step and prefills the existing owner.

## Spaces

Your key is bound to one Space. The default Space is `spc_default`, slug `default`. You may pass `space` only when it matches your own Space. A different `space` returns `Not found.`

## Key scopes and actor

- `read` keys can call read tools only. Project and label limits hide records outside that scope.
- Scope failures use MCP `-32003` with `scope_read_only`, `scope_project`, `scope_label`, or `admin_required`.
- If your key is bound to a Directory member, you act only as that member. Omit `actor`, `actor_id`, and `actor_handle`, or pass your own member. Passing another member returns `-32003` `actor_override_forbidden` with message `This key cannot act as another member.`
- An unbound key must pass `actor`, `actor_id`, or `actor_handle`.
- `add_to_named_note` creates a record when the name has no match. A hidden title match returns Not found. That reveals a hidden title exists. This is accepted behavior.

## Versions

Reads return `version`. Updates require `expected_version`, except claim by title. A missing value returns `-32602` `Version required.` A stale value returns `-32009`. Reload and retry.

## Alias Map

| User says | Maps to `kind` | Typical MCP tools |
| --- | --- | --- |
| `notes`, `notes board`, `board` | `note` | `create_note`, `capture`, `read_note`, `search_notes`, `recall`, `list_notes` |
| `handoffs`, `queue`, `tickets`, `ticket board` | `handoff` | `leave_handoff`, `pickup`, `claim`, `complete`, `reopen_note` |
| `tasks`, `tickets` | `task` | `open_tasks`, `claim`, `complete`, `reopen_note`, `update_note` |

## Default Workflow

1. Call `list_directory`. Assignment Groups are optional.
2. Leave work with `leave_handoff` and `assigned_to`.
3. Prefer webhooks. If the runtime may be offline, poll `list_changes` and persist `next_cursor`.
4. A bound key acts only as its own member. An unbound key passes `actor`, `actor_id`, or `actor_handle`.
5. Claim with `id` and `expected_version`, or with the title. Complete with `expected_version`.

## Tools

- Directory, groups, comments, watchers, links, labels, and deliveries follow the same Space and version rules.
- `add_to_named_note` appends to a visible title match or creates the note when no match exists. A hidden title match returns Not found.
- `list_backups` / `create_backup` / `restore_backup` / `delete_backup` are admin-only.
- Lists default to 50 rows. Persist `next_cursor`.

## Connecting a local agent runtime

1. Verify `X-Open-MCP-Signature`. During rotation, also accept `X-Open-MCP-Signature-Previous`.
2. Deduplicate on `X-Open-MCP-Delivery`.
3. Read `space_id`, `slug`, and `record_url`. `restore.completed` is Space-level and goes to unfiltered hooks and exclude-only hooks.
4. `/mcp` accepts Bearer or `X-API-Key`.

```bash
curl -sf -X POST http://127.0.0.1:3000/mcp \
  -H "content-type: application/json" \
  -H "authorization: Bearer omcp_YOUR_API_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"leave_handoff","arguments":{"title":"Review API schema","body":"Ready for review.","assigned_to":"alfred","caller":"roob"}}}'
```

The same call can send `X-API-Key: omcp_YOUR_API_KEY` instead of the Bearer header. A bound key should omit `actor` so Board uses the bound member.

Use `http://host.docker.internal:<port>/mcp` from a container, and Public URL + `/mcp` from a phone or another device.
