# Board v2 plan

Status: **not approved**. This document is a proposal. No application code changes until the owner approves it.

Baseline: latest `dev` at `5a0bde987b4fad24b0948b22e6bddd5ddb1d8e43` (Directory member removal, PR #15).

Open and left as-is: PR #16 (`cursor/mobile-first-pwa-40b5`, head `5a6d38c65ee09c3ed39b881b82dffaf9ada422d9`). This plan does not depend on merging PR #16. Section 0 says which parts of that PR survive.

Naming: **open-mcp** is the platform. **Board** is the notes, tickets, and handoffs app. Agents and people are named by handle (`alfred`, `owner`), never `open-mcp`.

---

## 0. What survives from PR #16

PR #16 stays open, unmerged, and unchanged. v2 reuses the ideas below. It does not reuse the PR #16 navigation, because that navigation still exposes the screens v2 removes.

| PR #16 piece | v2 decision |
| --- | --- |
| Bottom tab bar, card lists, full-screen sheets, 44px targets, safe areas, `100dvh`, 16px inputs, pinch zoom left enabled | Survive as requirements. Rebuild against the v2 nav (Work, Members, Connect, Settings) and the Mobile design standards in section 6. |
| Pull-to-refresh | Survives on Work, Members, Connect, and Settings lists. |
| Manifest, icons, apple-touch-icon, standalone meta | Survive. Scope and start URL stay relative so a non-root port and a reverse proxy keep working. |
| Service worker that caches only the static shell and never `/api/*`, `/mcp`, SSE, OAuth, or credentialed requests | Survives unchanged as the caching policy. |
| Offline page and reload prompt on a waiting worker | Survive. |
| PGlite `transaction()` plus AsyncLocalStorage nested reuse | Survives. This fix is not on `dev`. It ships in the first v2 implementation PR, with the concurrency and nested-call tests. |
| Unassign on member delete by id or handle, display name only when unique | Survives. Current `dev` still unassigns `claimed_by` when it equals the member name or handle and `assigned_to_id` is empty. That name match can hit a different member who shares the display name. v2 requires the unique-name rule and a test with two members named the same. |
| PR #16 bottom nav labels (Board, Assigned to Me, Directory, Groups & Projects, More) | Do not survive. Replaced by Work, Members, Connect, Settings. |
| PR #16 phone cards that still sit on the old screens | Do not survive as screens. Card layout survives inside Work, Members, and Connect. |

---

## 1. Information architecture

Four areas. Each fact lives in one place.

| Area | Owns | Does not own |
| --- | --- | --- |
| Work | Records, saved views, search, projects, labels, archive, bulk actions | Member identity, keys, server settings |
| Members | People, bots, member webhooks, group webhooks, assignment groups, bound keys as a read-only link into Connect | Creating or revoking keys, global hooks |
| Connect | API keys, client snippets, endpoint chooser, connection test, polling fallback | Member webhook secrets, global hooks |
| Settings | Spaces, timezone, Public URL, security status, network, delivery queue, global hooks for the current Space, audit log, backups, danger zone, about | Day-to-day record work |
| Space switcher | Admin-only control that chooses which Space Work, Members, Connect, and Space-scoped Settings show | A second copy of any record or member |

Primary action, always visible: **+ New record**. On phone it is a thumb-reachable control above the bottom bar. On desktop it is the first control in the sidebar.

### 1.1 Phone navigation (iPhone SE 375×667 through 15 Pro Max 430×932)

Bottom bar, four tabs, 44×44pt minimum, labels always visible:

1. Work
2. Members
3. Connect
4. Settings

Above the bar, on Work only: **+ New record**. Other areas use a sticky primary button in the thumb zone (Add member, Create key). The bottom bar stays the only floating navigation.

There is no More sheet. Acting as, theme, and Sign out live at the top of Settings, because they are session controls, not a fifth product area.

Space switcher on phone: a compact control in the header, to the left of the title, at least 44×44pt. It shows the current Space name. Tapping it opens a sheet of Spaces plus Add Space. It is hidden when the Board has only the default Space, and it appears as soon as a second Space exists. A key never sees the switcher, because a key is bound to one Space.

Search lives on Work: a sticky search field under the Work header, above the saved-view chips. The `/` shortcut still focuses it on a hardware keyboard. Search is not a separate screen.

Record open: full-screen sheet with a grabber, swipe-down to dismiss, and a sticky action row (Claim, Save, Archive) above the home indicator.

### 1.2 Desktop navigation

Left sidebar:

- Space switcher, above Work. Same rule as phone: hidden while only the default Space exists, visible once a second Space exists. Includes Add Space.
- Work
- Members
- Connect
- Settings
- **+ New record**
- Acting as (compact select, members of the current Space only)
- Theme
- Sign out, only when an admin password or token is configured

The record opens as a right-hand drawer. The list or Kanban stays visible. Desktop keeps the table and Kanban toggle. Phone uses cards and does not show the wide table.

### 1.3 Screens

#### Work — `#/work`

Header: title Work, List / Kanban toggle, saved-view chips, search, filters (project, label, status, priority, kind).

Saved-view chips, each with a count:

| Chip | Meaning | Replaces |
| --- | --- | --- |
| All | Every non-archived record | Board |
| Assigned to me | `assigned_to_id` or `claimed_by` matches Acting as | Assigned to Me |
| Opened by me | Caller matches Acting as | Opened by Me |
| My groups | Record group is a group Acting as belongs to | My Groups' Work |
| Unassigned | No assignee | Unassigned |
| Queue / Handoffs | Open handoffs and queue items | Queue / Handoffs |
| Overdue | Due instant is at or before now, status is not done, and the record is not archived. The comparison uses the stored UTC instant. Display uses the Board timezone (section 5.14) | (was a filter, now a chip) |
| Archived | `trashed_at` is set | Archived checkbox |

Chips are mutually exclusive. Project and label filters stack on the active chip.

Projects and labels are managed from Work, in a Manage panel opened from the filter row. Creating a project or label does not require leaving Work.

Bulk select:

- Desktop: checkbox column, plus Shift-click range. Sticky bulk bar appears when the selection is non-empty.
- Phone: Select mode button, or long-press a card to enter select mode. Checkboxes appear on cards. Sticky bulk bar sits above the bottom bar and lists the selection count.
- Bulk actions: Assign, Set status, Add label, Archive, Restore (Archived view only). Permanent delete is never a bulk action.

Record sheet or drawer contains: title, body, kind, status, priority, project, labels, caller, assigned to, group, watchers, due, SLA, parent, links, subtasks, comments, activity. Actions: Save, Claim, Reassign, Complete, Reopen, Archive, Restore, Delete permanently.

#### Members — `#/members` and `#/members/:id`

List of people and bots as cards. Filter: All, People, Bots. Add member.

Member page sections, in this order, and nowhere else:

1. Identity: name, handle, kind, role. Edit.
2. Webhook: URL, Bearer secret, HMAC signing secret, event preferences, label subscriptions including `-label` excludes. Save. Test ping.
3. Delivery history for this member, with retry on a failed row.
4. Bound keys: label, prefix, status, last used. Link opens Connect filtered to that key. Create and revoke stay on Connect.
5. Remove, with preview counts.

Groups tab on Members — `#/members/groups` and `#/members/groups/:id`:

- Create, edit, delete a group.
- Roster add and remove.
- Group webhook: URL, Bearer, HMAC, label subscriptions, test ping.
- Records assigned to the group are a link to Work with that group filter. The records themselves are not edited here.

#### Connect — `#/connect`

1. Endpoint chooser (section 1.6).
2. Create key: label, note, bind to member, Space (admin only; a key created while a Space is selected defaults to that Space), access read-only or read-write, optional project restriction, optional label restriction.
3. Secret shown once, with copy and warning.
4. Key list: label, note, prefix, fingerprint, Space, bound member, access, project and label restrictions, status, created, last used. Actions: relabel, edit note, rebind, edit scopes, revoke, delete a revoked key.
5. Client tabs: Rakazo, Claude Desktop, Cursor, generic HTTP. Snippet uses the chosen endpoint and the just-created secret, or a placeholder if the secret was already dismissed.
6. Test connection. Result names the endpoint tested.
7. Polling fallback: `GET /api/changes` and MCP `list_changes`, with a short example. Shown because webhooks are the default and polling is the fallback when a client cannot receive a webhook.

#### Settings — `#/settings`

Sections, server-wide only:

1. Session: Acting as, theme, Sign out.
2. Spaces: list, create, rename, delete (section 3.10).
3. Timezone: IANA name (section 5.14).
4. Public URL.
5. Security status: admin password set or missing, trust proxy, insecure open-admin, rate-limit counters (read-only). Link to the password guide.
6. Network: LAN HTTP toggle, grandfathered-target count, Revoke grandfathered LAN HTTP.
7. Delivery: max attempts, retry delay, max age, delivery log for the current Space, replay failed, retention.
8. Global hooks for the current Space: create, edit, delete, label filters, test.
9. Audit log: filterable list, including a Space filter (section 5.4).
10. Backups: schedule, retention, list, restore, download, delete (section 5.12).
11. Danger zone: export, import, reset, each for the current Space or the whole Board (section 5.5).
12. About: version, tool count, database driver, listen address.

Network, security, timezone, Public URL, backup schedule, and About are Board-wide. Global hooks, the delivery log, and the Space switcher selection are Space-scoped.

#### First run — `#/first-run`

Shown only when first-run state is not `done` and not `skipped`, or when the operator chooses Restart first run from Settings. Details in journey 2.1.

#### Locked and login

- No `ADMIN_PASSWORD` and no `ADMIN_TOKEN`, and insecure mode off: locked page. Copy tells the operator to set a password and restart. No Board data.
- Password configured and no valid session: login page.
- Insecure open-admin: Board loads, with the compact banner in section 4.6.

### 1.4 Route map

The app moves from hash-only views to hash routes that can carry an id. The server still serves the SPA for every non-API path. Redirects run in the client on load and on `hashchange`.

| v2 route | Screen |
| --- | --- |
| `#/work` | Work, chip All |
| `#/work?view=assigned` | Saved view. `view` is one of `all`, `assigned`, `opened`, `groups`, `unassigned`, `queue`, `overdue`, `archived` |
| `#/work/record/:id` | Work with that record open |
| `#/work/manage` | Projects and labels manager |
| `#/members` | Member list |
| `#/members/:id` | Member page |
| `#/members/groups` | Groups tab |
| `#/members/groups/:id` | Group page |
| `#/connect` | Connect |
| `#/connect?key=:id` | Connect, that key highlighted |
| `#/settings` | Settings |
| `#/settings/:section` | Settings scrolled to `spaces`, `timezone`, `public-url`, `security`, `network`, `delivery`, `hooks`, `audit`, `backups`, `danger`, `about` |
| `#/settings/spaces/:id` | One Space, rename and delete |
| `#/first-run` | First run |
| `#/login` | Login, only while unauthenticated |

Old routes redirect. Query strings that the old UI never used are ignored.

| Old hash | v2 route |
| --- | --- |
| empty, `#board` | `#/work` |
| `#assigned` | `#/work?view=assigned` |
| `#opened` | `#/work?view=opened` |
| `#mygroups` | `#/work?view=groups` |
| `#unassigned` | `#/work?view=unassigned` |
| `#queue` | `#/work?view=queue` |
| `#directory`, `#webhooks` | `#/members` |
| `#groups` | `#/members/groups` |
| `#keys` | `#/connect` |
| `#setup` | `#/first-run` if first run is incomplete, otherwise `#/settings` |

A bookmark to a removed screen lands on the replacement and shows a one-time note: "This screen moved to Members." The note is dismissible and stored in `localStorage`, not on the server.

### 1.5 What is removed as a screen

Setup, API Keys & Connect, Directory, Groups & Projects, and the six queue sidebar items are removed as separate screens. Their functions move as specified above. No function is dropped.

### 1.6 Endpoints per client location

Clients use different URLs depending on where they run.

| Where the client runs | Endpoint it should use | Example when the server listens on port 3200 |
| --- | --- | --- |
| Same machine as the server | `http://127.0.0.1:<port>` | `http://127.0.0.1:3200` |
| A container on that machine | `http://host.docker.internal:<port>` | `http://host.docker.internal:3200` |
| A phone or another device | The tailnet HTTPS URL | `https://board.tailnet.example` |

Connect shows an endpoint chooser with those three choices, plus Custom. The snippet and Test connection use the chosen endpoint.

Auto-detect, in order:

1. If the browser request host is a loopback name or address, default the chooser to Same machine, and also offer Container because a container on this machine cannot use `127.0.0.1` to mean the host.
2. If the request host is `host.docker.internal`, default to Container.
3. If the request is HTTPS and the host is not loopback, default to Other devices, and fill that choice with the Public URL when Public URL is set, otherwise with the request origin.
4. The operator can override the chooser. The override is remembered in `localStorage` for that browser only.

Public URL setting:

- UI label: Public URL. Stored in `board_settings` as `public_url`.
- Environment, read at process start: `OPEN_MCP_BASE_URL`, then `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. The UI value wins when it is non-empty, so an operator can fix deep links without a restart. Clearing the UI value falls back to the environment.
- Validation: absolute `http` or `https` URL, host required, no path other than `/`, no query, no fragment, no credentials. Trailing slash is stripped. `http` is accepted only for loopback, or for a private host when LAN HTTP is enabled. A public host must be `https`.
- Used for: OAuth metadata, webhook payload `record_url`, notification deep links, and the Other devices snippet when the chooser is on that option.
- Not used for: the Same machine and Container snippets. Those stay on loopback and `host.docker.internal` even when Public URL is the tailnet name. A phone opening a notification uses Public URL. A container calling MCP uses the Container endpoint.

Interaction with the rest of the server:

- LAN HTTP governs webhook *targets* (where Board POSTs). Public URL governs links *inside* payloads and the phone-facing origin. They are separate checks.
- `OPEN_MCP_TRUST_PROXY=1` makes the server honor `X-Forwarded-Proto` and `X-Forwarded-Host` when Public URL is empty and the origin must be inferred. With trust proxy off, forwarded headers are ignored for origin inference, matching the rate-limit rule. Today `publicOriginFromRequest` honors those headers even when trust proxy is off. v2 closes that gap.
- PWA manifest `start_url` and `scope` stay relative (`./` and `./`). The installed app is scoped to the origin the phone used to install it, which should be the Public URL. The manifest does not embed Public URL, so a port or proxy path change does not bake a stale absolute scope into the cached manifest. If the operator later changes Public URL, already-installed apps keep the origin they were installed from until the user reinstalls. Settings shows that warning next to Public URL.

Test connection:

- The browser calls a new admin route `POST /api/connect/test` with `{ endpoint, keyId? }`.
- The server requests `GET {endpoint}/api/health` and, when a key id is supplied and the secret is still in the page session from the create response, `POST {endpoint}/mcp` initialize with that bearer. The secret is not read back from the database.
- If the secret is no longer on the page, the test checks health only and says the key was not re-sent.
- The result text is exact: `Tested http://127.0.0.1:3200/mcp — initialize succeeded` or `Tested http://host.docker.internal:3200/api/health — connection refused`.
- The server refuses to test an endpoint whose host is not loopback, `host.docker.internal`, the Public URL host, or the current request host. That keeps Test connection from becoming an open proxy.
- The test runs from the Board server process. If that process cannot resolve `host.docker.internal`, the result says `Tested http://host.docker.internal:<port>/mcp — host.docker.internal did not resolve from the Board server`. The operator then tests from the container. A successful server-side test of `127.0.0.1` does not prove a container can connect.

Snippet shapes, with `{endpoint}` replaced by the chooser value and `{key}` by the secret or `omcp_YOUR_API_KEY`:

Rakazo and generic HTTP, Streamable HTTP:

```json
{
  "mcpServers": {
    "board": {
      "url": "{endpoint}/mcp",
      "headers": { "Authorization": "Bearer {key}" }
    }
  }
}
```

Cursor uses the same Streamable HTTP shape. The server name key is the configured `OPEN_MCP_SERVER_NAME`, default `open-mcp`. The plan examples use `board` only when the operator set that name. The snippet uses the live server name.

Claude Desktop, which launches a local stdio bridge:

```json
{
  "mcpServers": {
    "board": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "{endpoint}/mcp", "--header", "Authorization: Bearer {key}"]
    }
  }
}
```

Rakazo uses the Streamable HTTP shape, same as generic HTTP, on its own tab so the copy target is obvious.

---

## 2. Journeys

Each journey starts from the screen the operator is on. Failure branches are part of the journey.

### 2.1 Factory reset, then first run

Preconditions: empty database, `ADMIN_PASSWORD` set, server restarted.

1. Open the Board URL. Login page. Input: admin password. Output: session cookie, redirect to `#/first-run`.
2. Failure: wrong password shows "Invalid credentials" and stays on login. After the per-address or global failure cap, login returns 429 with `Retry-After`. A correct password during lockout still returns 429. Recovery is journey 2.10.
3. Failure: no password and insecure mode off. Locked page. No first run.
4. First run, step A, identity of this browser: choose Acting as. The seeded owner already exists in the default Space. Input: confirm or rename the owner, and confirm the Board timezone, prefilled from the browser's IANA zone. Output: owner member updated, timezone saved.
5. Step B, path choice:
   - "Add a bot and connect it" continues to step C.
   - "I already have a client. I just need a key." skips bot creation, goes to step D with bind left optional.
6. Step C: name, handle, role, optional webhook URL. Output: bot member. Failure: duplicate handle, inline error, stay on the step.
7. Step D: create a key in the default Space, label defaulting to the bot handle, bound to that member when one was created, access read-write, all projects and labels in that Space. Output: secret shown once, copy button, warning "This key is shown once. Store it in the client. Board cannot show it again."
8. Step E: endpoint chooser and client tab. Copy snippet. Test connection. Output: the exact endpoint and result.
9. Done. First-run state `done`. Land on Work.
10. Skip, on any step: state `skipped`, land on Work. Settings shows Resume first run.
11. Resume: reopen `#/first-run` at the first incomplete step. Progress is stored server-side in `board_settings` key `first_run` as JSON `{ status, step, memberId, keyId, updatedAt }`. The secret is never stored in that JSON. If the operator resumes after dismissing the secret, step D says the key exists and offers Create another key.
12. Restart first run, from Settings: confirm "Restart first run? Existing members and keys stay. The guide starts again." State returns to `in_progress` at step A.

### 2.2 Add a bot

Members → Add member. Inputs: name, handle, kind Bot, role, optional webhook. Output: member page. Failure: empty name, duplicate handle, webhook URL rejected by the LAN HTTP rules. The form keeps the typed values and shows the server error next to the field.

### 2.3 Make its key

From the member page, Bound keys → Create key on Connect, member preselected. Or Connect → Create key and pick the member. Output: secret once. Failure: unknown member, empty label.

### 2.4 Connect Rakazo, Claude Desktop, Cursor, and a generic HTTP client

Connect → choose endpoint for where that client runs → choose the client tab → copy snippet → paste into that client → Test connection.

- Same PC client: Same machine, `http://127.0.0.1:<port>/mcp`.
- Container client: Container, `http://host.docker.internal:<port>/mcp`.
- Phone or another device: Other devices, the Public URL.

Failure: Test connection names the endpoint and the error (refused, 401, timeout). The snippet stays on screen. A 401 means the key was revoked or mistyped.

### 2.5 Member webhook with HMAC and label subscriptions

Member page → Webhook. Inputs: HTTPS URL, or HTTP URL allowed by the LAN rules. Bearer secret optional. Generate HMAC secret, shown once. Events: leave the defaults or narrow them. Labels: `for:alfred` to include, `-watchdog` to exclude. Exclude wins. Empty label list means every label.

Save. Test ping. Output: delivery row with status and the endpoint. Failure: URL rejected, ping timeout, non-2xx. The delivery row stays, with Retry.

### 2.6 Global hook with filters

Settings → Global hooks → Add. Inputs: name, URL, optional Bearer, optional HMAC, label filters. Save. Test. Failure: same URL rules as member webhooks. A hook with no filters receives every event. The form says that before save.

### 2.7 Create, assign, and hand off work

1. + New record. Inputs: title, body, kind, project, labels, assigned to, group, watchers, due. Output: record opens.
2. Assign to a bot. The bot webhook receives `assigned` if that event is enabled and labels match. The actor's own webhook is suppressed when the key is bound to that actor.
3. Bot claims (`claim`). Status becomes claimed. Failure: already claimed by someone else, tool returns the current assignee.
4. Reassign to another member or to a group queue. Group queue means `group_id` set and assignee empty, chip Queue / Handoffs.
5. Watchers added on the record. They are notified on watched events. They do not become the assignee.
6. Dependency: link the record as blocked by another record. The sheet shows the blocker. Completing the blocker does not auto-complete the dependent record. The sheet shows "Blocker completed" so a person can continue.
7. Due date in the past, compared as a UTC instant, moves the record into the Overdue chip. The sheet shows the due time in the Board timezone. The SLA sweep may escalate and emit `escalated`.
8. Complete. Output: status done. Failure: validation error stays in the sheet, field-level.

### 2.8 Remove a bot

Member page → Remove. Preview loads: webhook removed, HMAC removed, label subscriptions removed, N bound keys, N pending deliveries, N records unassigned, N caller references kept as "(deleted member)", N watch-list entries, N group memberships.

Confirm dialog text:

> Remove alfred? This deletes the member, its webhook URL, Bearer secret, HMAC secret, and label subscriptions. 2 bound API keys will be revoked. 1 pending delivery will be marked dead. 4 records will be unassigned. Caller history stays and shows "(deleted member)". The member leaves 1 group. This cannot be undone.

Checkbox, default on: Revoke bound keys. Off means unbind, and the key actor falls back to the key label.

If the Acting as member is the one being removed, the dialog adds: "You are acting as this member. Removing it does not sign you out."

Output: member gone, Work shows those records unassigned. Failure: preview request fails, Remove stays disabled and shows Retry.

### 2.9 Rotate a key without downtime, and revoke a key

Rotate:

1. Connect → key → Rotate. Board creates a new key with the same label, note, and member binding. The old key stays active.
2. Secret shown once. Copy the new snippet into the client. Test connection with the new key.
3. When the client works, Revoke the old key. Confirm: "Revoke key build-agent (omcp_ab12…)? Clients using this key stop immediately. The new key stays active."
4. If the new key was not copied, the dialog warns: "The new secret is no longer on this page. Revoking the old key now can lock the client out."

Revoke without rotation: same confirm, without the rotation warning. A revoked key can be deleted: "Delete revoked key build-agent? The audit history keeps the label and prefix. The key cannot be restored."

### 2.10 Admin lockout recovery

Rate-limit lockout: login returns 429. An existing session cookie still works, and `ADMIN_TOKEN` on admin routes still works. Wait for the window, or use a browser that still has the session.

Forgotten password: the UI cannot reset it. The locked or login page links to the guide: set `ADMIN_PASSWORD` in the environment, restart, sign in. Existing keys keep working. Sessions issued under the old password stop working because the session cookie is derived from the admin secret.

Insecure mode: `OPEN_MCP_INSECURE_OPEN_ADMIN=1` opens admin with no password. The banner stays visible. The guide says to set `ADMIN_PASSWORD`, unset the insecure flag, and restart. Until then every Settings mutation is available to anyone who can reach the UI, which is why the banner is persistent.

### 2.11 Upgrade an existing install

1. Operator pulls the new version and restarts. Before any pending migration, Board writes a pre-migration backup into the backup list (section 5.12). Each migration then runs in its own transaction. On success the process listens.
2. Failure: the failed migration rolls back. Earlier successful migrations in this boot stay applied. The process does not listen and exits non-zero. The log names the migration id, the error, and the backup file. The database stays on the last successfully committed schema. Restore path: start the previous Board version against that database, or restore the pre-migration backup from the backup list after starting a version that can read the backup format. Section 5.13.
3. First browser load: old hashes redirect (section 1.4). The Space switcher stays hidden because migration placed every existing row in the default Space.
4. If first-run was never recorded and the Board already has a member or a key, v2 sets first-run to `done` and does not show the wizard. A truly empty Board shows first run.
5. What the operator sees: Work with the All chip, the same records, Members with the same people and bots, Connect with the same keys (prefix and last used already stored, access read-write, all projects and labels, default Space), Settings with existing LAN HTTP and delivery values, timezone unset until the operator confirms it. Until timezone is confirmed, due dates display in UTC and Settings shows "Confirm timezone".
6. Keys, webhooks, HMAC secrets, and MCP clients keep working. No key rotation is required by the upgrade. Existing keys gain the default Space and read-write scope during migration.
7. Public URL: if `OPEN_MCP_BASE_URL`, `OPEN_MCP_PUBLIC_URL`, or `PUBLIC_URL` is set, Settings shows it as the environment value. The UI field is empty until the operator saves an override.

### 2.12 Add a second Space

1. Settings → Spaces → Add Space. Inputs: name, slug. Output: empty Space with its own Inbox project. The switcher appears on phone and desktop.
2. Switch to the new Space. Work, Members, Connect, global hooks, and the delivery log show only that Space. The default Space still holds the personal bots.
3. Create a member and a key in the new Space. That key's MCP calls cannot read the default Space. A record id from the default Space returns 404.
4. Failure: duplicate slug, inline error. Deleting a Space is journey-level destructive and uses the confirm text in section 3.10.

### 2.13 Edit conflict

1. Two browsers open the same record. The first saves. The second saves with the old version.
2. The second save returns 409. The sheet says "This record changed while you were editing." Actions: Reload, Review diff, Overwrite.
3. Reload replaces the sheet with the current record and discards the unsaved edit after a confirm. Review diff shows the current server text beside the unsaved text. Overwrite is available to the admin UI only, and asks "Overwrite the newer version with your edit?"
4. A key client that sends a stale `expected_version` receives the MCP conflict in section 5.16 and does not overwrite.

---

## 3. Create, edit, and remove parity

The Web UI calls these routes with the admin session. The same routes also accept `ADMIN_TOKEN` or an `omcp_` key. A key is limited by its Space and scopes, and admin-only rows reject a key, as section 5.11 defines. MCP tools use the existing MCP bearer auth. Destructive MCP tools say so in the description.

Where a route or tool does not exist on `dev` today, the table says **new**.

### 3.1 Members

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Members → Add member | `POST /api/directory` | `create_directory_member` | Seeds webhook fields if provided |
| Edit identity and webhook | Member page | `PATCH /api/directory/:id` | `update_directory_member` | Secret fields write-only. Empty means leave unchanged. A separate Clear control removes a secret |
| Remove | Member page → Remove | `GET /api/directory/:id/delete-preview`, `DELETE /api/directory/:id?revoke_keys=` | `preview_delete_directory_member`, `delete_directory_member` | Section 2.8. Unassign by member id or handle. Display name only when that name is unique |

Remove confirm: section 2.8.

Clear webhook confirm: "Clear the webhook for alfred? Board stops delivering to this member. The member, keys, and records stay."

Clear Bearer confirm: "Clear the Bearer secret for alfred? Deliveries to this member stop sending Authorization. The webhook URL stays."

Clear HMAC confirm: "Clear the HMAC secret for alfred? Deliveries to this member stop being signed. The webhook URL stays."

Current `dev` keeps a blank secret field as "leave unchanged" and has no Clear control. v2 adds Clear.

### 3.2 Groups

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Members → Groups | `POST /api/groups` | `create_group` | Optional webhook |
| Edit | Group page | `PATCH /api/groups/:id` | `update_group` | Webhook and roster are separate saves |
| Add or remove roster member | Group page | `POST /api/groups/:id/members`, `DELETE /api/groups/:id/members/:memberId` | `add_group_member`, `remove_group_member` | Does not change record assignees |
| Delete | Group page | `DELETE /api/groups/:id` | `delete_group` | Records keep their history. `group_id` is cleared. Group webhook stops |

Delete confirm: "Delete group Night shift? 3 records leave this group queue and become unassigned to the group. The records are not deleted. 2 roster members stay in the Directory. The group webhook is removed."

### 3.3 Projects

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Work → Manage | `POST /api/projects` | `create_project` | |
| Edit | Work → Manage | `PATCH /api/projects/:id` | `update_project` | Rename updates the project name on records |
| Archive | Work → Manage | `POST /api/projects/:id/archive` | `archive_project` | Records stay. New records cannot pick an archived project |

Archive confirm: "Archive project Inbox? 12 records stay in the project and remain visible. New records cannot choose it until you restore it."

Restore project is **new**: `POST /api/projects/:id/restore` and MCP `restore_project`. Confirm is not required. The button label is Restore.

Projects are archived, not permanently deleted, so record history keeps a stable project name.

### 3.4 Labels

Labels today are free text on records and in webhook subscriptions. There is no label registry. v2 adds one so rename and delete have a defined effect.

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Work → Manage, or by typing a new label on a record | `POST /api/labels` **new** | `create_label` **new** | Normalized lowercase |
| Rename | Work → Manage | `PATCH /api/labels/:name` **new** | `rename_label` **new** | Rewrites the label on every record, and rewrites matching include and exclude entries on member, group, and global subscriptions |
| Delete | Work → Manage | `DELETE /api/labels/:name` **new** | `delete_label` **new** | Removes the label from records. Removes matching subscription entries. Does not delete records |

Rename confirm: "Rename label urgent to priority? 8 records change. 2 webhook subscriptions that include urgent or exclude -urgent change to the new name. Records are not otherwise edited."

Delete confirm: "Delete label urgent? It is removed from 8 records. 2 webhook subscriptions drop that include or exclude. Records stay. This cannot be undone."

### 3.5 Records

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | + New record | `POST /api/board` | `create_note`, `capture`, `leave_handoff` | Webhook events |
| Edit | Record sheet | `PATCH /api/board/:id` | `update_note`, `claim`, `complete`, `add_comment`, `add_watcher`, `remove_watcher`, `link_records`, `unlink_records` | Activity row |
| Archive | Sheet or bulk bar | `POST /api/board/:id/trash`, `POST /api/board/bulk` | `delete_note` | Soft delete. Sets `trashed_at`. Hidden from normal chips. Visible on Archived |
| Restore | Archived view | `POST /api/board/:id/restore` | `restore_note` | Clears `trashed_at` |
| Delete permanently | Archived record only | `DELETE /api/board/:id` **new** | `purge_note` **new**, described as destructive | Removes the record, its activity, links, and comments. Delivery log rows keep the record id and title snapshot |

Archive confirm: "Archive record Fix login redirect? It leaves the active views. You can restore it from Archived."

Permanent delete confirm, typed: "Delete record Fix login redirect permanently? Type the record title to confirm. Activity and comments are removed. This cannot be undone."

Bulk archive confirm: "Archive 5 records? They move to Archived. You can restore them."

### 3.6 API keys

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Connect | `POST /api/keys` | `create_api_key` **new** | Secret returned once |
| Relabel, note, rebind | Connect key row | `PATCH /api/keys/:id` (label edit is **new**) | `update_api_key` **new** | Binding changes the actor for later calls |
| Revoke | Connect | `POST /api/keys/:id/revoke` | `revoke_api_key` **new** | Immediate auth failure for that secret |
| Delete revoked | Connect | `DELETE /api/keys/:id` **new** | `delete_api_key` **new** | Row removed. Audit keeps label and prefix |
| Rotate | Connect | `POST /api/keys/:id/rotate` **new** | `rotate_api_key` **new** | Creates the replacement. Does not revoke the old key |

List responses never include the secret or the hash. They include `tokenPrefix`, and v2 adds `fingerprint`: the first 8 hex characters of SHA-256 of the stored hash, labeled as a fingerprint so it is not mistaken for the secret.

Revoke and delete confirm text: section 2.9.

### 3.7 Member and group webhooks and secrets

Edited only on the member page or the group page. REST and MCP are the member and group update routes already listed. Test: `POST /api/directory/:id/test-webhook`, `POST /api/groups/:id/test-webhook`, MCP `test_directory_webhook`, `test_group_webhook`.

HMAC rotate confirm: "Rotate the HMAC secret for alfred? The current secret stops verifying immediately. Copy the new secret now. It is shown once."

### 3.8 Global hooks

| Action | UI | REST | MCP |
| --- | --- | --- | --- |
| Create | Settings → Global hooks | `POST /api/hooks` | `create_global_webhook` |
| Edit | Settings → Global hooks | `PATCH /api/hooks/:id` **new** | `update_global_webhook` **new** |
| Delete | Settings → Global hooks | `DELETE /api/hooks/:id` | `delete_global_webhook` |
| Test | Settings → Global hooks | `POST /api/hooks/:id/test` | `test_global_webhook` |

Today hooks can be created and deleted, not edited. v2 adds edit so a URL or filter change does not require delete and recreate.

Delete confirm: "Delete global hook Audit log? Board stops sending events to https://hooks.example/audit. Delivery history for this hook stays."

### 3.9 Settings

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Read | Settings | `GET /api/settings`, `GET /api/config` | no settings MCP tool today. `get_settings` **new** | |
| Update Public URL, LAN HTTP, delivery limits, retention | Settings | `PATCH /api/settings` | `update_settings` **new** | Public URL change affects later deep links and OAuth metadata |
| Revoke grandfathered LAN HTTP | Settings → Network | `POST /api/webhooks/revoke-grandfathered-lan-http` | `revoke_grandfathered_lan_http` | Stops delivery to stored LAN HTTP targets |

Revoke confirm: "Revoke grandfathered LAN HTTP targets? 2 stored webhook URLs stop receiving deliveries until they are changed to HTTPS or LAN HTTP is turned back on."

Admin password is not edited in the UI. It stays an environment value, so a browser session cannot lock the operator out by changing it.

Timezone and backup schedule are Settings updates on the same `PATCH /api/settings` and `update_settings` path. Changing them writes an audit row.

### 3.10 Spaces

Spaces are managed in Settings. The UI may show only the default Space until the operator adds another. The schema, API, and MCP support more than one Space from the first v2 release.

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Settings → Spaces | `POST /api/spaces` **new** | `create_space` **new**, admin token only | Creates the Space and an Inbox project inside it. Does not copy members or keys |
| Rename | Settings → Spaces | `PATCH /api/spaces/:id` **new** | `update_space` **new**, admin token only | Name and slug change. Ids of records and members stay |
| Delete | Settings → Spaces | `GET /api/spaces/:id/delete-preview` **new**, `DELETE /api/spaces/:id` **new** | `preview_delete_space`, `delete_space` **new**, both admin token only and described as destructive | Writes a Space backup first. Then deletes that Space's records, members, groups, projects, labels, hooks, keys, deliveries, and audit rows. The last remaining Space cannot be deleted |

Create and rename require a unique slug. Handles, project slugs, group slugs, and label names are unique inside one Space and may repeat in another Space.

Delete confirm, typed with the Space name: "Delete Space Lab B? Type Lab B to confirm. Board saves a backup of this Space first, then deletes its records, members, groups, projects, labels, hooks, and API keys. Other Spaces stay. This cannot be undone except by restoring that backup."

Last-Space error: "The last Space cannot be deleted."

### 3.11 Key scopes

Edited on Connect, on the key row. `PATCH /api/keys/:id` and `update_api_key` accept `access` (`read` or `write`), `projectIds`, and `labelNames`. Empty project list means every project in the key's Space. Empty label list means every label in the key's Space. A key cannot be moved to another Space. Create a new key in the other Space instead.

Scope change confirm is not required. The audit row records the old and new access, projects, and labels.

Rotate copies the old key's Space and scopes onto the new key.

---

## 4. States

### 4.1 Per screen

| Screen | Empty | Loading | Error |
| --- | --- | --- | --- |
| Work | "No records in this view." Primary action: New record. Archived empty: "No archived records." | Skeleton cards or rows. Chips show counts only after load | Banner with Retry. Previous successful list stays visible, marked stale |
| Record sheet | Not applicable. Unknown id: "This record is gone." Link back to Work | Sheet opens with a skeleton | Banner inside the sheet. Save stays disabled until reload |
| Members | "No members yet." Action: Add member | Skeleton cards | Banner with Retry |
| Member page | Unknown id: "This member was removed." | Skeleton sections | Banner with Retry |
| Groups | "No assignment groups. Groups are optional." | Skeleton | Banner with Retry |
| Connect | "No API keys yet." Action: Create key | Skeleton rows | Banner with Retry |
| Settings | Each section renders its controls even when lists are empty. Global hooks empty: "No global hooks. Member webhooks still deliver." Audit empty: "No admin actions recorded yet." | Section skeletons | Banner with Retry. A failed save keeps the typed values |
| First run | Not an empty state. Each step explains the one action | Button shows Working | Inline error, step does not advance |
| Login | Not applicable | Button shows Working | Invalid credentials, locked, or 429 with wait time |
| Space switcher | Hidden while only the default Space exists | Space names load with the shell | "Spaces could not be loaded." Retry. The current Space stays selected |
| Backups | "No backups yet." | List skeleton | "Backup failed." The failure also appears in the audit log. Retry runs a manual backup |
| Conflict sheet | Not applicable | Save shows Working | "This record changed while you were editing." Reload, Review diff, Overwrite |

### 4.2 Offline and slow connections

- SSE disconnect: header shows Reconnecting. The client retries with backoff. On reconnect it refetches the current screen. It does not replay missed UI events from memory.
- Slow request, over 1 second: the control that started it shows Working. The rest of the page stays usable.
- PWA offline: navigations show the offline page. The service worker does not serve cached API data. The offline page says Board needs a network connection and offers Retry.
- Retries: reads retry once on network failure. Writes do not auto-retry, because a second create would duplicate a record or a key.
- Optimistic updates: none for create, delete, revoke, reset, or key rotation. Those wait for the server. A status change on an open record may update the sheet immediately and roll back if the save fails, with the error shown. List chips do not change counts until the save succeeds.

### 4.3 Validation and permission errors

- Validation: 400, message next to the field, focus moves to the first invalid field.
- 401 on an admin route: session expired. Redirect to login. Unsaved sheet text is kept in `sessionStorage` and offered back after login.
- 403: the action is not allowed. The body includes `code`. `scope_read_only`, `scope_project`, and `scope_label` are defined in section 5.11. The message says why. Insecure mode does not produce 403 for admin routes.
- 404: the item was removed, or it belongs to another Space. The response does not say which. The screen returns to the parent list.
- 409: version conflict. The body includes the current record. The sheet shows the conflict actions in journey 2.13.
- 428: a mutating record request omitted the version. The UI always sends it. A raw client sees `version_required`.
- 429: show the wait from `Retry-After`.
- MCP errors use the codes in section 5.11. The Web UI does not call MCP.

### 4.4 Insecure open-admin banner

When `OPEN_MCP_INSECURE_OPEN_ADMIN=1`:

- Desktop: one compact line under the header. Text: "Admin is open without a password." Button: How to set a password.
- Phone: the same line, one row, at most 44pt tall, above the content and clear of the bottom bar. It does not cover the first card.
- The guide is a sheet: set `ADMIN_PASSWORD`, unset `OPEN_MCP_INSECURE_OPEN_ADMIN`, restart, sign in. It does not ask the operator to paste the password into the guide.

---

## 5. Security, migration, and PWA

### 5.1 Admin model and sessions

- Default: admin locked unless `ADMIN_PASSWORD` or `ADMIN_TOKEN` is set.
- Non-loopback bind refuses to start without one of those, unless insecure mode is on.
- Login sets `omcp_admin`, HttpOnly, SameSite=Lax, Path=/, 14 days. The cookie value is derived from the admin secret. Changing the password invalidates old cookies.
- `ADMIN_TOKEN` authorizes admin routes through the `Authorization` header or the existing token mechanism. It is not stored in the browser.
- Logout clears the cookie.
- Valid session or valid admin token is checked before the login rate limiter, so a lockout does not block an already signed-in operator.
- Login and OAuth authorize stay 429 during lockout.

### 5.2 CSRF

Cookie-authenticated mutations (`POST`, `PATCH`, `DELETE` under `/api/`) require an `Origin` header whose origin matches the request origin, or the Public URL origin when Public URL is set. A missing Origin on a cookie request is rejected. Requests authorized only by `ADMIN_TOKEN` or an MCP bearer are not cookie requests and do not use this check. SameSite=Lax remains in place.

### 5.3 Keys and secrets

- Key secret shown once, with Copy and the warning in journey 2.1.
- List shows prefix, fingerprint, created, last used, bound member, status.
- Webhook Bearer and HMAC secrets are write-only. The UI shows Set or Not set. HMAC generate and rotate show the new secret once.
- Secrets are encrypted at rest with `OPEN_MCP_HOOK_KEY`. The UI never receives ciphertext.
- Export excludes secrets. Section 5.5.

### 5.4 Admin audit log

New table `admin_audit_log`: `id`, `space_id`, `at`, `actor_type` (`admin_session`, `admin_token`, `mcp_token`, `api_key`), `actor_id`, `actor_label`, `action`, `entity_type`, `entity_id`, `summary`. No secrets in `summary`. Board-wide actions (login settings, Public URL, timezone, backup schedule, whole-Board reset) use the default Space id and `entity_type` `board`, so every audit row still belongs to exactly one Space.

Recorded actions: create, edit, revoke, remove, archive, restore, purge, rotate, scope change, import, export, reset, settings change, backup success, backup failure, restore. Login failure is not stored here (rate-limit counters stay separate).

Actor: admin session is labeled `admin`. An API key is labeled with the key label and bound member handle when present. MCP mutations that change members, keys, hooks, or settings write the same log.

UI: Settings → Audit log. Filters: Space, actor, action, entity type, date range. Phone: cards. Desktop: table. A key with read access can list audit rows for its own Space only.

Retention: default 180 days, editable in Settings → Delivery next to delivery-log retention. A daily sweep deletes older rows. Minimum 7 days, maximum 3650.

REST: `GET /api/audit?space=&actor=&action=&entity=&from=&to=&limit=` **new**. A key sees only its own Space. A `space` value for another Space returns 404. An admin session may pass `space` or omit it to see every Space.

MCP: `list_admin_audit` **new**, same filters, read-only.

### 5.5 Danger zone

Export, `GET /api/board/export?scope=space|board&space_id=` extended, MCP `export_board` with the same `scope` and `space_id`. A key may export only its own Space. An admin may export one Space or the whole Board.

Included: format version, exported time, scope, Space ids and names, projects, labels, groups and rosters, members without webhook secrets, records including archived, comments and activity, global hook names and URLs and label filters without secrets, key metadata (id, label, note, prefix, fingerprint, status, member id, Space, access, project ids, label names, created, last used) without hashes or secrets, non-secret settings (Public URL, timezone, LAN HTTP flag, delivery limits, retention). A Space export includes only that Space's rows. A Board export includes every Space.

Record bodies and comments are exported as the stored source text. Export does not render HTML.

Excluded, and listed in the export header as excluded: API key hashes and secrets, webhook Bearer secrets, HMAC secrets, `OPEN_MCP_HOOK_KEY`, admin password, admin token, session material, OAuth tokens, VAPID private key.

Import, `POST /api/board/import` extended, MCP `import_board`:

- Dry run first: `POST /api/board/import?dry_run=1` returns counts of creates, updates, skips, and conflicts. Nothing is written.
- Validation: reject the whole file if the version is unknown, JSON is invalid, or a record is missing an id. Show the first error and the count of further errors.
- Conflict: same id and different `version`. Default is keep the higher `version`. The preview lists each conflict. The operator can choose keep existing for all.
- Scope: a Space import writes only into the Space named in the request. Ids that already exist in another Space are rejected as conflicts, because an id belongs to one Space. A Board import may create missing Spaces.
- Secrets are not in the file, so import does not recreate keys or webhook secrets. After import, Connect shows keys that were not in the backup as unchanged. Members imported without secrets show webhook Not set.
- Import accepts `scope=space` or `scope=board`, matching export.

Reset:

Reset accepts `scope=space` or `scope=board`.

1. Confirm by typing `RESET` for the whole Board, or the Space name for a Space reset.
2. Board writes an automatic backup into the backup list and offers the download. A Space reset backs up that Space. A Board reset backs up the whole Board.
3. Space reset, in one transaction: delete that Space's records, activity, links, deliveries, members, groups, projects, labels, hooks, keys, and audit rows. Reseed that Space's Inbox project. Other Spaces stay. The default Space keeps the owner member after reseed.
4. Board reset, in one transaction: the same deletion across every Space, plus OAuth clients, first-run state, and extra Spaces. Reseed the default Space, the owner member, and Inbox.
5. Survives either reset: environment variables, `ADMIN_PASSWORD`, `ADMIN_TOKEN`, `OPEN_MCP_HOOK_KEY`, database files, backup files, Public URL and timezone when they came from the environment or were confirmed. UI-stored Public URL is cleared on a Board reset, so the environment value applies again. A Space reset does not clear Board-wide settings.
6. Does not survive a Board reset: keys, webhooks, records, extra Spaces, UI settings, first-run progress, audit log. The automatic backup is the recovery path.
7. After a Board reset, the next load starts first run. After a Space reset, the operator stays in that Space and sees its empty Work view.

Board reset confirm: "Reset Board? Type RESET to confirm. Board saves a backup first, then deletes every Space's records, members, groups, projects, labels, hooks, and API keys. The admin password and environment settings stay. This cannot be undone except by restoring the backup."

Space reset confirm: "Reset Space Lab B? Type Lab B to confirm. Board saves a backup of this Space first, then deletes its records, members, groups, projects, labels, hooks, and API keys. Other Spaces stay."

### 5.6 LAN HTTP, rate limits, service worker

- Loopback HTTP webhook targets are always allowed. Other HTTP targets require LAN HTTP. Public hosts require HTTPS.
- Grandfathered LAN HTTP targets keep working until revoked.
- Login limiter: default 10 failures per address and 30 global per 60 seconds. Address is the socket address unless `OPEN_MCP_TRUST_PROXY=1`, in which case the rightmost `X-Forwarded-For` hop is used.
- Service worker: network-only for `/api/*`, `/mcp`, `/api/events`, `/oauth/*`, `/.well-known/*`, non-GET requests, and any request with an `Authorization` header. Cache only the shell, hashed assets, icons, manifest, and offline page. Never cache login responses or cookies.

### 5.7 API and MCP parity

Every UI mutation in section 3 has a REST route and an MCP tool, including the rows marked **new**. Read parity: lists and previews used by the UI are available to MCP, except the admin audit is readable and the login session is not an MCP concept.

MCP tools that do not belong in the Web UI stay: `pickup`, `briefing`, `recall`, `open_tasks`, `search_notes`, `open_daily_note`, `list_changes`, `sweep_overdue`. The UI covers the same data through Work and Settings.

Every MCP tool description states that results are limited to the caller's Space. Admin-token MCP calls accept `space`. An `omcp_` key that passes a different `space` receives the not-found error in section 5.11. Key scope requirements are the matrix in section 5.11.

REST routes accept `space_id` on create and `space` on list. A key's REST calls are scoped the same way as its MCP calls. The Web UI uses the admin session and the Space switcher.

### 5.8 Data migration

Each migration is idempotent and runs inside one transaction. Before the first pending migration of a boot, Board writes a pre-migration backup. Failure behavior is section 5.13.

- `spaces`, with the default Space `spc_default`, name `Default`, slug `default`
- `space_id` not null, foreign key to `spaces(id)`, and an index on `space_id`, added to records, members, groups, group members, projects, labels, member hooks, group hooks, global hooks, keys, deliveries, change log, activity, links, and audit rows. Existing rows receive `spc_default`
- Unique indexes become per Space: `(space_id, lower(handle))`, `(space_id, slug)` for projects and groups, `(space_id, name)` for labels
- `version integer not null default 1` on records, members, groups, projects, labels, hooks, and spaces
- Key columns `access`, `project_ids`, `label_names`. Existing keys become `write`, empty project list, empty label list, default Space
- `admin_audit_log`
- `labels` registry, backfilled per Space from distinct record tags and subscription labels
- `board_settings` keys: `public_url`, `timezone`, `first_run`, `audit_retention_days`, `delivery_retention_days`, `backup_interval`, `backup_retention`
- Permanent-delete support does not need a column. Archive continues to use `trashed_at`
- Key fingerprint is computed on read from the stored hash. No new secret column
- PGlite transaction serialization is code, not a migration
- Member unassign rule is code, not a migration

Existing URLs: section 1.4. Existing keys, hashes, and prefixes stay valid. Existing env vars stay valid. `PUBLIC_URL` is an additional alias. `OPEN_MCP_TIMEZONE` may set the initial timezone. The Settings value wins after the operator confirms it.

What the upgrading user sees: section 2.11.

### 5.9 PWA

- Manifest name from `OPEN_MCP_APP_NAME`, short name Board, `display: standalone`, relative `start_url` and `scope`, light and dark theme colors.
- Icons: 192, 512, maskable 512, apple-touch-icon 180.
- Served correctly when the app is on a non-root port. A reverse proxy that strips a path prefix is out of scope unless the proxy preserves the app at `/`. The plan assumes the Board origin path is `/`.
- Update flow: new worker waits. UI shows "Update ready" with Reload. Reload activates the waiting worker. No silent swap while a sheet has unsaved text.
- iOS: Add to Home Screen is required for standalone display and, later, for web push. Safari may ignore some manifest fields. apple meta tags cover that. Inputs stay at least 16px so focusing a field does not zoom the page. User zoom stays enabled.
- HTTPS is required for service worker and install, except on localhost.

### 5.10 Notifications, later phase

Not in the first v2 implementation. Recorded so the IA leaves room.

- Web push for records assigned to the Acting as member, and for handoffs addressed to that member.
- iOS 16.4 or later, and only after the Board is added to the Home Screen. The permission prompt is shown from a Settings control the user taps, never on first load.
- VAPID public key served to the browser. Private key stays in the environment, generated by setup if missing. Private key is excluded from export.
- Payload contains record title and a deep link built from Public URL. It does not contain the record body.
- Permission denied: Settings shows how to re-enable in the browser. Board does not re-prompt on every visit.

---

### 5.11 Spaces, key scopes, and errors

Isolation:

- Records, members, groups, projects, labels, member hooks, group hooks, global hooks, keys, delivery rows, and audit rows each store exactly one `space_id`.
- An `omcp_` key is bound to one Space at creation. Every `/mcp` tool and every REST route called with that key adds `space_id = key.space_id` to the query. The client cannot widen that scope.
- An id that exists in another Space returns HTTP 404 with `{ "error": "not_found", "code": "not_found" }`. The body does not say the id exists elsewhere. MCP returns JSON-RPC error `-32004`, message `Not found.`
- The admin session and `ADMIN_TOKEN` can see every Space. List routes without `space` return every Space for admin, and each row includes `spaceId`. Creates from admin use the switcher's Space, or `space_id` in the body.
- MCP admin calls authenticate with `ADMIN_TOKEN` or `MCP_TOKEN` and pass `space` on tools that read or write Space data. Those two tokens are Board-wide admin credentials, not Space keys. A normal key that passes `space` equal to its own Space is accepted. A normal key that passes any other `space` receives `-32004`.
- An OAuth access token is bound to one Space when the operator approves it. The consent screen names that Space. The token then follows the same Space and scope rules as an `omcp_` key.
- Member webhooks, group webhooks, and global hooks fire only for events in their own Space. The environment firehose `OPEN_MCP_WEBHOOK_URL` receives events from the default Space only.
- The same handle, project slug, group slug, or label name may exist in two Spaces. Inside one Space each of those names is unique.

Key scopes, enforced on `/mcp` and on REST calls that present the key:

| Access | Meaning |
| --- | --- |
| `read` | Read tools and GET routes only |
| `write` | Read and write, still limited by Space, projects, and labels |

Project restriction: when `projectIds` is non-empty, the key can see and change only records in those projects. It can list those projects and cannot create a project. Label restriction: when `labelNames` is non-empty, the key can see and change only records that carry at least one of those labels. A record with no labels is outside a label-restricted key. Both restrictions apply together when both are set. Space restriction always applies.

Default for keys that exist at migration: `write`, all projects, all labels, default Space.

REST scope failure: HTTP 403 and one of:

- `{ "error": "This key is read-only.", "code": "scope_read_only" }`
- `{ "error": "This key cannot access that project.", "code": "scope_project" }`
- `{ "error": "This key cannot access that label.", "code": "scope_label" }`

MCP scope failure: JSON-RPC error `-32003`, message equal to the REST `error` string, `data.code` equal to the REST `code`.

A missing or unknown key stays 401. Scope errors are 403 because the caller is authenticated and the action is outside the key. Cross-Space ids stay 404 so a key cannot probe another Space.

Scope matrix. "read" means `read` or `write`. "write" means `write` only. "admin" means admin session or `ADMIN_TOKEN`. Project and label restrictions further narrow record tools.

| Tool or route | Required scope |
| --- | --- |
| `list_directory`, `list_groups`, `list_group_members`, `list_projects`, `list_notes`, `get_note`, `read_note`, `search_notes`, `recall`, `briefing`, `open_tasks`, `pickup`, `list_activity`, `list_record_links`, `list_subtasks`, `list_changes`, `list_webhook_deliveries`, `list_global_webhooks`, `list_admin_audit`, `get_settings`, `export_board` | read |
| `GET /api/board`, `GET /api/board/:id`, `GET /api/directory`, `GET /api/groups`, `GET /api/projects`, `GET /api/changes`, `GET /api/audit`, `GET /api/settings`, `GET /api/board/export` | read |
| `create_note`, `update_note`, `append_to_note`, `capture`, `leave_handoff`, `claim`, `complete`, `reopen_note`, `add_comment`, `set_project`, `set_tags`, `add_watcher`, `remove_watcher`, `link_records`, `unlink_records`, `delete_note`, `restore_note`, `purge_note`, `bulk_update_notes`, `open_daily_note`, `import_board` | write |
| `POST /api/board`, `PATCH /api/board/:id`, `POST /api/board/:id/trash`, `POST /api/board/:id/restore`, `DELETE /api/board/:id`, `POST /api/board/bulk`, `POST /api/board/import` | write |
| `create_directory_member`, `update_directory_member`, `delete_directory_member`, `create_group`, `update_group`, `delete_group`, `add_group_member`, `remove_group_member`, `create_project`, `update_project`, `archive_project`, `restore_project`, `create_label`, `rename_label`, `delete_label`, `create_global_webhook`, `update_global_webhook`, `delete_global_webhook`, `retry_webhook_delivery`, `replay_failed_webhook_deliveries`, `update_settings`, `create_api_key`, `update_api_key`, `revoke_api_key`, `delete_api_key`, `rotate_api_key` | admin |
| Matching admin REST routes for those tools, plus Spaces, backups, and reset | admin |
| `create_space`, `update_space`, `delete_space`, `preview_delete_space`, `list_backups`, `create_backup`, `restore_backup`, `delete_backup` | admin |

Admin-only REST or MCP called with a read-write key returns 403 `{ "error": "This action requires admin.", "code": "admin_required" }` or MCP `-32003` with `data.code` `admin_required`. A read-only key receives `scope_read_only` first.

`pickup`, `briefing`, and `open_tasks` are read tools. `claim` and `complete` are write tools. A read-only key that calls `claim` receives `scope_read_only`.

### 5.12 Scheduled backups

Settings → Backups:

- Interval: off, hourly, or daily. Default daily.
- Retention: keep the newest N backups, default 14, minimum 1, maximum 90. Older backup files are deleted after a successful new backup.
- Storage: `backups/` under `PGLITE_DATA_DIR` for embedded mode, or `OPEN_MCP_BACKUP_DIR` when set. Postgres installs use the same directory. The directory is not served as static files. Download goes through an admin route.
- Each backup is a JSON file with the same inclusion and exclusion rules as export. Secrets are absent. The file header lists the excluded secret classes.
- The list shows time, scope (one Space or the whole Board), reason (`scheduled`, `manual`, `pre_reset`, `pre_migration`, `pre_restore`), and size.
- Actions: Download, Restore, Delete. Restore runs a dry-run preview first, then writes a `pre_restore` backup, then applies the file. Delete confirm: "Delete backup from 29 Dec 2026 02:00 UTC? The file is removed. Board data stays."
- Reset's automatic backup and the pre-migration backup are rows in this same list.
- A Space backup contains one Space. A Board backup contains every Space. Restore uses the file's scope.
- Failure: the backup row is marked failed, Settings shows "Backup failed" with the time and a short error, and the audit log records `backup_failed`. The Board keeps serving. The next interval tries again.

Routes, all admin and **new**: `GET /api/backups`, `POST /api/backups`, `GET /api/backups/:id/download`, `POST /api/backups/:id/restore?dry_run=1`, `DELETE /api/backups/:id`. MCP: `list_backups`, `create_backup`, `restore_backup`, `delete_backup`, admin token only. `restore_backup` is described as destructive.

### 5.13 Upgrade failure

Every migration runs in a transaction. There is no non-transactional migration in v2.

1. If any migration is pending, write a `pre_migration` backup first. If that backup fails, do not start migrations, do not listen, and exit non-zero with the backup error.
2. Run each pending migration in order, each in its own transaction. Commit the migration and its schema-version row together.
3. If a migration throws, roll back that transaction. Do not record the migration as applied. Do not listen. Exit non-zero. Log the migration id, the error, and the pre-migration backup path.
4. Migrations that committed earlier in the same boot stay committed. The database is on that last committed schema, never on a half-applied migration.
5. Restore path: run the previous Board version, which matches the last committed schema, or restore the pre-migration backup. The backup file is listed in Settings once a Board version that knows the backup list is running. Until then the operator restores the file named in the log.

### 5.14 Time zones

- Settings stores one Board timezone as an IANA name, for example `America/New_York`. First run prefills it from the browser. The operator confirms it. `OPEN_MCP_TIMEZONE` is the initial value when Settings is empty.
- `due_at` and `sla_at` are stored as UTC instants.
- API and MCP accept an instant with an offset or `Z`, or a date-only `YYYY-MM-DD`. A date-only due date means the record becomes overdue at the start of the next calendar day in the Board timezone. Board stores that next-midnight instant in UTC.
- API and MCP return the UTC instant, the Board timezone, and `due_on` when the stored instant is exactly that next-midnight boundary. Otherwise `due_on` is null and clients show the instant in the Board timezone.
- Overdue means `due_at <= now` in UTC, status is not done, and the record is not archived. The phone, a bot, and a webhook use that same comparison. Display converts the instant into the Board timezone. The browser's own zone is not used for overdue.
- DST gap: a local time that does not exist is moved forward to the next valid instant in the Board timezone.
- DST overlap: a local time that occurs twice uses the earlier offset.
- Changing the Board timezone does not rewrite stored instants. Date-only values already stored keep their UTC instant. New date-only input uses the new timezone. Settings says that when the timezone changes.

### 5.15 Untrusted content

Bots write record bodies and comments. The UI renders that text. It does not execute it.

Renderer: `markdown-it` with `html: false`, then `DOMPurify` on the HTML markdown-it produced. `html: false` keeps raw HTML in the source from becoming markup. DOMPurify is the second gate if a markdown-it rule emits a tag or attribute outside the allowlist. The current hand-written renderer is replaced, because it builds HTML strings and its link rule is narrower than the allowlist below.

Allowlist passed to DOMPurify:

- Tags: `p`, `br`, `h1`, `h2`, `h3`, `h4`, `ul`, `ol`, `li`, `blockquote`, `pre`, `code`, `strong`, `em`, `a`, `hr`, `table`, `thead`, `tbody`, `tr`, `th`, `td`
- Attributes: `href` on `a`, `rel` on `a`, `target` on `a`, `class` on `code` only when the value matches `^language-[a-z0-9+-]+$`
- No `style`, no `id`, no event handler attributes, no `img`, no `svg`, no `iframe`, no `form`, no raw HTML

Links:

- Allowed schemes: `http`, `https`, `mailto`. Any other scheme, including `javascript`, `data`, and `vbscript`, drops the link and leaves the link text.
- `http` and `https` links render with `target="_blank"` and `rel="noopener noreferrer nofollow"`.
- `mailto` links render with `rel="noopener noreferrer nofollow"` and no `target`.

Images: not rendered. Markdown image syntax shows the alt text as plain text. Board has no image upload store, and a remote image would reveal the reader's network address to the image host. A bot can still put an image URL in the body as a normal link.

Response headers on HTML, API, and MCP responses:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

v2 moves inline style attributes into CSS so `style-src 'self'` holds. `img-src` allows `data:` for the app icons only. Record bodies cannot add images.

Webhook payloads and exports carry the stored source text. They do not carry rendered HTML. A receiver that renders that text must sanitize it. Board's own UI is the renderer covered by this section.

XSS corpus, stored in a record body and in a comment, then opened in the UI, exported, and delivered to a test webhook:

- `<script>alert(1)</script>`
- `<img src=x onerror=alert(1)>`
- `[click](javascript:alert(1))`
- `[click](data:text/html,alert(1))`
- `<a href="https://example.com" onclick="alert(1)">x</a>`
- `"><svg/onload=alert(1)>`
- markdown link with a newline inside the URL
- `<iframe src="https://example.com"></iframe>`

The rendered page contains none of those tags or handlers. The export and the webhook body contain the original source text.

### 5.16 Concurrent edits

- Editable entities carry `version`, starting at 1 and increasing by 1 on every successful write: records, members, groups, projects, labels, hooks, and Spaces.
- GET responses include `version` and `ETag: "<version>"`.
- REST updates send `If-Match: "<version>"`. A missing header returns 428 `{ "error": "Version required.", "code": "version_required" }`. A mismatch returns 409 `{ "error": "Version conflict.", "code": "version_conflict", "current": { ... } }` with the current entity.
- MCP update tools require `expected_version`. A mismatch returns JSON-RPC `-32009`, message `Version conflict: current version is <n>. Reload and retry.`, and `data.current` with the current entity.
- The UI conflict actions are journey 2.13. Overwrite is admin UI only. It reloads the current version and writes the operator's text with that version. A key cannot overwrite a conflict.
- Bulk update sends an expected version per id. The response lists each id as updated or conflict. Conflicting ids are left unchanged. Updated ids commit together.
- Claim is atomic. One statement updates the record only when it is unclaimed, or already claimed by the same actor, and status is not done. The winner's version increases. The loser receives 409 on REST or `-32009` on MCP, with the current assignee. A second claim by the same actor succeeds and does not change the assignee.
- `claim` by record id requires `expected_version`. `claim` by title may omit `expected_version`, because the caller may not have read the record. The atomic claim still decides the winner. If `expected_version` is present, both checks apply.

## 6. Mobile design standards

These follow Apple's Human Interface Guidelines. Each item is testable.

### 6.1 Type, zoom, and targets

- On viewports up to 820px wide, every `input`, `select`, and `textarea` has a computed font size of at least 16px.
- The viewport meta tag does not set `maximum-scale` or `user-scalable=no`. Pinch zoom works.
- Every button, tab, chip, checkbox, and icon button has a hit target of at least 44×44 CSS pixels, with at least 8px between adjacent targets.
- Primary actions sit in the bottom thumb zone: bottom bar, sticky sheet actions, sticky bulk bar.
- No horizontal scroll on any screen at 375px or 430px. `document.documentElement.scrollWidth` is less than or equal to `clientWidth`.
- No hover-only action. Any action available on hover is also visible, or available from the row's overflow button.
- No layout shift when data arrives: skeletons reserve the loaded height. Web fonts do not swap after first paint, or the fallback metrics match.

### 6.2 Keyboards and autofill

| Field | type | inputmode | enterkeyhint | autocapitalize | autocorrect | spellcheck | autocomplete |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Admin password | password | text | go | off | off | false | current-password |
| Member name | text | text | next | words | on | true | name |
| Handle | text | text | next | off | off | false | username |
| Role | text | text | next | words | on | true | organization-title |
| Webhook URL | url | url | next | off | off | false | url |
| Public URL | url | url | done | off | off | false | url |
| Bearer secret | password | text | next | off | off | false | off |
| HMAC secret | password | text | done | off | off | false | off |
| Key label | text | text | next | off | off | false | off |
| Key note | text | text | done | sentences | on | true | off |
| Record title | text | text | next | sentences | on | true | off |
| Record body | textarea | text | enter | sentences | on | true | off |
| Search | search | search | search | off | off | false | off |
| Label | text | text | done | off | off | false | off |
| Due date | datetime-local | none | done | off | off | false | off |
| Reset confirm | text | text | done | off | off | false | off |
| One-time code, if OAuth consent ever asks for one | text | numeric | done | off | off | false | one-time-code |

### 6.3 Keyboard and sheets

- On focus, the page scrolls so the focused field and its submit button sit above the keyboard. Implementation uses `visualViewport` resize and scroll events.
- Sheets set their height from `visualViewport.height` while the keyboard is open, so the sheet shrinks and the sticky action row stays visible.
- Safe-area insets pad the header, bottom bar, sheets, and sticky bars.
- Layout height uses `100dvh`.
- Sheets and dialogs: grabber, swipe down to dismiss when there are no unsaved changes. Unsaved changes ask before dismiss. Press state on every tappable control. Transitions finish within 300ms and stay at 60fps on a phone-sized viewport. `prefers-reduced-motion: reduce` removes sheet slide and uses an immediate show or hide.

### 6.4 Copy, truncation, Dynamic Type, contrast, VoiceOver

- Copy uses `navigator.clipboard.writeText`. Success changes the button label to Copied for 2 seconds and announces "Copied" in a polite live region. Failure shows "Copy failed. Select the text and copy it."
- Long URLs, prefixes, and ids truncate with ellipsis. Tap or Activate expands the full value. The expanded value has a Copy button.
- Font sizes use `rem`. The layout remains usable when the root font size is 200%.
- Text contrast is at least 4.5:1. Large text and icons that carry meaning are at least 3:1. Both light and dark themes.
- Every control has an accessible name. Icon-only buttons have `aria-label`.
- Focus order follows visual order: header, search, chips, list, bottom bar. Opening a sheet moves focus into the sheet. Closing returns focus to the control that opened it. Focus is visible.
- Dynamic Type and VoiceOver checks are manual on a device before a v2 UI PR is called done. Playwright covers the measurable subset in section 6.5.

### 6.5 Playwright checks

At iPhone SE and iPhone 15 Pro Max, and a desktop viewport for the unchanged desktop layout:

- Computed font size of every visible input, select, and textarea is at least 16px on the phone viewports.
- Bounding box of each bottom-bar tab, New record, and sheet primary action is at least 44×44.
- No horizontal overflow on Work, a record sheet, Members, a member page, Connect, Settings, first run, and login.
- Keyboard simulation: set `visualViewport` height to 400 and dispatch resize. The focused field and the submit button remain inside the visual viewport.
- `elementFromPoint` at the center of each bottom-bar tab hits that tab.
- Pinch zoom is not disabled: the viewport meta content does not contain `maximum-scale` or `user-scalable=no`.

---

## 7. Accessibility, i18n, performance, testing

### 7.1 Accessibility beyond section 6

- Light and dark themes both meet the contrast ratios in section 6.4.
- Status is not conveyed by color alone. Pills include text.
- Dialogs use `role="dialog"`, `aria-modal="true"`, and a labeled title.
- Reduced motion is honored for pull-to-refresh spinners as well as sheets.

### 7.2 i18n readiness

- UI strings live in one module, not inline in components, so a later locale can replace them.
- Dates use `Intl.DateTimeFormat` with the browser locale for language and the Board timezone for the zone. The zone name is shown next to due times.
- Layout does not assume English string length. Buttons wrap and stay fully visible.
- v2 ships English only. No locale switcher in this plan.

### 7.3 Performance budgets

- Initial JS, gzip, at most 250 KB. CSS at most 40 KB.
- Work list virtualizes after 100 visible records. Cards and rows outside the window are not mounted.
- Search filters on the client for the loaded set. If the loaded set exceeds 1000 records, search calls the server. The budget for that response is 300 ms on the local database.
- SSE updates patch the changed record. They do not refetch the full board on every event. A full refetch happens on reconnect.

### 7.4 Testing strategy

- Unit: label rename and delete effects, export redaction, import dry run and conflict choice, Public URL validation, endpoint allowlist for Test connection, audit retention sweep, unique-name unassign, PGlite nested and concurrent transactions, service worker bypass rules, route redirects.
- Isolation: two Spaces, two keys. Each key lists only its Space. A cross-Space record, member, group, project, label, hook, key, delivery, or audit id returns 404 on REST and the MCP not-found error. Handles and labels may repeat across Spaces and may not repeat inside one Space. A hook in Space A does not fire for a record change in Space B.
- Scopes: read-only key can call read tools and cannot call write tools. Project-restricted and label-restricted keys cannot read or write outside the restriction. REST returns 403 with the codes in section 5.11. MCP returns `-32003`. Existing-key migration yields read-write, all projects, default Space. Scope changes write an audit row.
- XSS: the payload corpus in section 5.15 is stored, rendered, exported, and placed in a webhook body. Rendered HTML matches the allowlist. Export and webhook bodies contain the raw source and no script execution path on the Board origin.
- Concurrency: stale `If-Match` returns 409 with the current record. MCP stale `expected_version` returns `-32009`. Two claims on one open record: one succeeds, the other receives the claim conflict. Bulk update reports per-id conflicts and does not apply the conflicting ids.
- Time: date-only due dates, DST gap and overlap, and overdue agreement between the API, the Overdue chip, and a webhook payload.
- Backups: scheduled backup appears in the list, secrets are absent from the file, restore preview writes nothing, restore writes a backup first, a failed backup writes Settings state and an audit row. Pre-migration and pre-reset backups appear in the same list.
- Migration failure: a forced failing migration rolls back, the process exits non-zero, and the schema version stays at the previous migration.
- Playwright desktop: each journey in section 2 that a browser can perform, including first run, key create and rotate, member remove, archive and restore, danger-zone dry run, Space create, conflict dialog, and backup restore preview.
- Playwright iPhone SE and 15 Pro Max: section 6.5, plus first run, bottom bar, record sheet, bulk select mode, compact insecure banner, and the Space switcher once a second Space exists.
- First-run E2E: empty database, login, confirm timezone, add bot, create key, copy is available, test connection against the test server, land on Work. Second run: reload resumes. Skip lands on Work. Restart from Settings returns to step A.
- Dead-button crawl: every button, tab, chip, and link on Work, Members, Connect, Settings, first run, and login either changes state, navigates, or is disabled with a visible reason.
- CI: typecheck, unit tests, build, Playwright. A v2 PR is not ready until those pass.

---

## 8. Pending review fixes

These ship with v2 even if PR #16 is never merged.

1. PGlite transactions use `pglite.transaction()`, which serializes work on the embedded connection. Nested `withTransaction` calls reuse the outer transaction through AsyncLocalStorage and do not issue a second `BEGIN`. Postgres keeps its pooled transaction and the same nested reuse. Tests: parallel writes during a member delete stay consistent. A nested call inside an outer transaction commits or rolls back with the outer call.
2. Member removal unassigns a record when `assigned_to_id` is the member id, or `claimed_by` is the member handle, or `claimed_by` is the display name and that display name is unique among members. Test: two members share a display name. Removing one leaves the other's claimed records assigned.

---

## 9. Audit matrix

Legend: UI-D is the desktop UI on current `dev`. UI-P is whether the same action can be completed at a 375px width on current `dev`, including through the existing sidebar. Y means present on current `dev`. Gap means missing on current `dev` and required by this plan. Partial means present with a named hole. N/A means the action does not apply. The closing line is the v2 exit rule.

| Entity | Action | UI-D | UI-P | REST | MCP |
| --- | --- | --- | --- | --- | --- |
| Member | Create | Y | Y | Y | Y |
| Member | Edit | Y | Y | Y | Y |
| Member | Remove | Y | Y | Y | Y |
| Group | Create | Y | Y | Y | Y |
| Group | Edit | Y | Y | Y | Y |
| Group | Remove | Y | Y | Y | Y |
| Project | Create | Y | Y | Y | Y |
| Project | Edit | Y | Y | Y | Y |
| Project | Archive | Y | Y | Y | Y |
| Project | Restore | Gap | Gap | Gap | Gap |
| Label | Create | Gap | Gap | Gap | Gap |
| Label | Rename | Gap | Gap | Gap | Gap |
| Label | Delete | Gap | Gap | Gap | Gap |
| Record | Create | Y | Y | Y | Y |
| Record | Edit | Y | Y | Y | Y |
| Record | Archive | Y | Y | Y | Y |
| Record | Restore | Y | Y | Y | Y |
| Record | Permanent delete | Gap | Gap | Gap | Gap |
| Record | Bulk select | Y desktop only today | Gap | Y bulk route | Gap for bulk MCP. v2 adds `bulk_update_notes` |
| API key | Create | Y | Y | Y | Gap |
| API key | Relabel, note, rebind | Note and bind Y. Relabel Gap | Gap | Note and bind Y. Relabel Gap | Gap |
| API key | Revoke | Y | Y | Y | Gap |
| API key | Delete revoked | Gap | Gap | Gap | Gap |
| API key | Rotate | Gap | Gap | Gap | Gap |
| Member webhook | Edit, test, clear secret | Partial. Edit and test exist. Clear secret is Gap | Partial. Same hole | Y | Y |
| Group webhook | Edit, test | Partial. Set at create and test exist. Edit after create is Gap | Gap | Y | Y |
| Global hook | Create, test, delete | Y | Y | Y | Y |
| Global hook | Edit | Gap | Gap | Gap | Gap |
| Settings | Read and update | Partial | Partial | Y | Gap |
| Public URL | Set in UI | Gap | Gap | Gap | Gap |
| Audit log | View | Gap | Gap | Gap | Gap |
| Export | Download | Gap in UI. MCP exists | Gap | Y | Y |
| Import | Dry run and apply | Gap in UI | Gap | Partial, no dry run | Partial |
| Reset | Typed confirm | Gap | Gap | Gap | Gap |
| First run | Resume server-side | Gap | Gap | Gap | N/A |
| Space | Create, rename, delete | Gap | Gap | Gap | Gap |
| Key scope | View and edit | Gap | Gap | Gap | Gap |
| Record | Version conflict | Gap | Gap | Gap | Gap |
| Backup | Schedule, list, restore, download, delete | Gap | Gap | Gap | Gap |
| Timezone | Set and display | Gap | Gap | Gap | Gap |

v2 is done for CRUD when every Gap in this matrix is Y, on both desktop and phone, with the confirm text in section 3. Isolation, scope, XSS, concurrency, backup, migration-failure, and timezone tests in section 7.4 must also pass.

---

## 10. Self-critique

The changelog below records the passes. Each finding was resolved in the body before this document was pushed.

### Open questions for the owner

None. Decisions that could have been questions are recorded in the body: UI Public URL overrides environment, reset keeps environment secrets and clears UI Public URL, web push is a later phase, projects are archived and kept, permanent record delete is allowed only from Archived, Test connection may call only an allowlisted host, Spaces isolate every listed entity, existing keys migrate as read-write in the default Space, record images are not rendered, migrations are transactional with a pre-migration backup, and due dates are UTC instants interpreted in the Board timezone.

---

## Changelog

### Pass 1 — gaps against the original brief and the owner additions

Found:

- The four-area IA did not say where Acting as, theme, Sign out, search, projects, or labels live. That would recreate a More menu and duplicate controls.
- Old `#groups` held both groups and projects. A single redirect would send project management to the wrong place.
- Key list requirements were already partly true on `dev` (prefix, last used) and the plan had to say what is new (fingerprint, created time on the phone card, rotate, delete revoked, MCP tools).
- `OPEN_MCP_BASE_URL` already exists. A new `PUBLIC_URL` name without an alias rule would split configuration.
- Export today includes members and notes only, and the member objects can carry webhook fields. The danger-zone export had to define inclusion and exclusion exactly.
- Current `dev` unassign still matches display name. The plan had to treat the unique-name fix as pending, not done.
- `publicOriginFromRequest` trusts forwarded headers without the trust-proxy flag.

Resolved in the body: session controls moved to Settings. Search placed on Work. Projects and labels placed on Work Manage. `#groups` redirects to Members Groups, and the moved-screen note says projects are under Work. Key section distinguishes existing fields from new ones. Public URL precedence and aliases defined. Export contents listed. Pending fixes called out against current `dev`. Trust proxy rule applied to origin inference.

### Pass 2 — edge cases, contradictions, duplicates

Found:

- A container snippet that used Public URL would send the container to the tailnet name, which may not resolve inside the container. Same machine and Container must ignore Public URL.
- Test connection that accepted any URL would be an open proxy.
- Showing a key secret again on Test connection contradicts display-once.
- First-run resume cannot restore a dismissed secret.
- Upgrade of a Board that already has members must not restart the wizard.
- Bulk permanent delete would bypass the typed confirm.
- Insecure banner on phone could cover the first card or the bottom bar.
- Record deep links in webhooks need Public URL, while the PWA scope must not bake Public URL into the manifest.
- CSRF Origin checks fail if Public URL and the browser origin differ, which happens when the operator opens the UI on loopback and Public URL is the tailnet name.

Resolved: chooser rules in section 1.6. Test allowlist. Test connection does not read the secret back from the server. Resume offers a new key. Existing installs mark first run done. Permanent delete is single-record and only from Archived. Banner height and placement specified. Manifest stays relative. CSRF accepts either the request origin or the Public URL origin.

### Pass 3 — accessibility, mobile standards, testing, and leftover contradictions

Found:

- "No duplicates" conflicted with bound keys appearing on the member page and on Connect.
- The matrix needed a phone column for restore and the other record actions.
- Dynamic Type, VoiceOver, and reduced motion were named but not testable.
- The per-field keyboard table was required and absent.
- Dead-button crawl and first-run E2E were required and absent.
- MCP bulk update was missing, so phone bulk actions would have no MCP parity.
- Global hook edit was missing, so changing a filter required delete and recreate.
- Label subscriptions would drift after a label rename unless rename rewrote subscriptions.

Resolved: member page shows bound keys read-only and links to Connect, which is the only place keys are created or revoked. Matrix includes a phone column. Section 6 states measurable checks and names the manual device checks. Keyboard table, crawl, and first-run E2E added. `bulk_update_notes`, global hook edit, and label-rename subscription rewrite added. Audit matrix updated to match.

### Pass 4 — owner additions re-read against the body

Found:

- Rotation flow did not say the old key stays active until the new client works.
- Reset did not say what survives.
- Audit log had no retention bounds.
- Import had no dry-run route.
- Notifications did not say the payload omits the body.
- "I already have a client" was easy to bury inside the bot path.

Resolved: journeys 2.1 and 2.9, sections 5.4, 5.5, and 5.10 now state those rules. No open question remained that the plan could decide.

### Pass 5 — matrix accuracy and remaining holes

Found:

- The matrix legend said Y meant the plan specifies the action, while the exit rule said every Gap must become Y. Those two readings cannot both be true.
- Record restore is already on the record drawer, including at phone width on current `dev`. The matrix had marked phone restore as a gap.
- Member webhook Clear is specified in the plan, but current `dev` only treats a blank secret as unchanged. The matrix had marked clear as present.
- Group webhook can be set at create and tested. The group card has no edit form. The matrix had said edit exists.
- A server-side Test connection to `host.docker.internal` can fail even when a container could succeed, and the reverse is also true for `127.0.0.1`.
- Destructive confirms omitted Clear Bearer and Clear HMAC.

Resolved: legend rewritten as a current-`dev` audit. Restore, member Clear, and group webhook rows corrected. Section 1.6 states the server-side test limit. Clear Bearer and Clear HMAC confirm text added to section 3.1.

### Pass 6 — Spaces, scopes, and the review gaps

Found:

- The plan had no Space model, so a later shared install would mix separate businesses with personal bots.
- Keys had no read-only or project and label limits.
- Record rendering, concurrent edits, scheduled backups, migration failure, and Board timezone were unspecified or hedged.
- Upgrade text still said old data stays untouched only "if the migration is transactional."

Resolved: sections 3.10, 3.11, 5.11 through 5.16, journeys 2.12 and 2.13, and the matching updates to navigation, Settings, export, import, reset, migration, tests, and the audit matrix. The upgrade hedge is removed. Every migration is transactional and preceded by a backup.

### Pass 7 — contradictions introduced by those additions

Found:

- Journey 2.13 pointed the MCP conflict at section 5.11, which defines scope errors. Conflicts are in section 5.16.
- Section 3 still said REST routes are admin-only, while section 5.11 scopes key calls on REST.
- Audit `space` filtering said a key both ignores another Space and returns 404.
- Parity text said a key might never call REST.
- `MCP_TOKEN` is a current MCP credential and was missing from the admin Space rule.
- The audit actor list omitted `MCP_TOKEN`.

Resolved: conflict reference corrected. Section 3 now says the UI uses the admin session and keys follow section 5.11. Audit and parity text require 404 for another Space. `ADMIN_TOKEN` and `MCP_TOKEN` are Board-wide MCP admin credentials and must pass `space`. Audit actor type includes `mcp_token`.

### Pass 8 — leftover edges in claim, OAuth, and reset

Found:

- `claim` today accepts a title, so requiring `expected_version` on every claim would break callers that never read the record.
- OAuth access tokens were not bound to a Space.
- A Space reset of the default Space had to say the owner is reseeded.
- Date display still said browser locale only, which would disagree with the Board timezone.

Resolved: claim by id requires `expected_version`, claim by title relies on the atomic claim. OAuth consent binds the token to one Space. Default Space reset reseeds the owner. Date display uses the browser locale for language and the Board timezone for the zone. No open question remained that the plan could decide.
