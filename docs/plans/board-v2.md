# Board v2 plan

Status: **not approved**. This document is a proposal. No application code changes until the owner approves it.

Baseline: latest `dev` at `5a0bde987b4fad24b0948b22e6bddd5ddb1d8e43` (Directory member removal, PR #15).

Open and left as-is: PR #16 (`cursor/mobile-first-pwa-40b5`, head `5a6d38c65ee09c3ed39b881b82dffaf9ada422d9`). This plan does not depend on merging PR #16. Section 0 says which parts of that PR survive.

Naming: **open-mcp** is the platform. **Board** is the notes, tickets, and handoffs app. Agents and people are named by handle (`alfred`, `owner`), never `open-mcp`.

---

## 0. What survives from PR #16

PR #16 stays open, unmerged, and unchanged while this plan is under review. v2 does not merge PR #16. The surviving pieces below are reimplemented on the v2 branches. If the owner later closes PR #16, that close is a separate decision. v2 reuses the ideas below. It does not reuse the PR #16 navigation, because that navigation still exposes the screens v2 removes.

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

Space switcher on phone: a compact control in the header, to the left of the title, at least 44×44pt. It shows the current Space name. Tapping it opens a sheet of Spaces plus Add Space. It is hidden when the Board has only the default Space, and it appears as soon as a second Space exists. While it is hidden, Add Space stays available in Settings → Spaces and in first run. A key never sees the switcher, because a key is bound to one Space.

Search lives on Work: a sticky search field under the Work header, above the saved-view chips. The `/` shortcut still focuses it on a hardware keyboard. Search is not a separate screen.

Record open: full-screen sheet with a grabber, swipe-down to dismiss, and a sticky action row (Claim, Save, Archive) above the home indicator.

### 1.2 Desktop navigation

Left sidebar:

- Space switcher, above Work. Same rule as phone: hidden while only the default Space exists, visible once a second Space exists. Includes Add Space. While the switcher is hidden, Add Space stays in Settings → Spaces.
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
5. Security: set, confirm, and change the admin password (section 5.1). Status for trust proxy, insecure open-admin, and rate-limit counters. A list of Board-wide tokens: `ADMIN_TOKEN`, `MCP_TOKEN` and the Space it is bound to, and whether each is set. The token values are not shown. Device list and Sign out all devices. Optional passkey registration after a password exists.
6. Network: LAN HTTP toggle, grandfathered-target count, Revoke grandfathered LAN HTTP.
7. Delivery: max attempts, retry delay, max age, delivery log for the current Space, replay failed, retention.
8. Global hooks for the current Space: create, edit, delete, label filters, test.
9. Audit log: filterable list, including a Space filter (section 5.4).
10. Backups: schedule, retention, list, restore, download, delete (section 5.12).
11. Danger zone: export, import, reset, each for the current Space or the whole Board (section 5.5).
12. About: version, tool count, database driver, listen address.
13. First run: Resume first run, and Restart first run.

Network, security, timezone, Public URL, backup schedule, and About are Board-wide. Global hooks, the delivery log, and the Space switcher selection are Space-scoped.

#### First run — `#/first-run`

Shown only when first-run state is not `done` and not `skipped`, or when the operator chooses Restart first run from Settings. Details in journey 2.1.

#### Locked and login

- No UI password hash, no `ADMIN_PASSWORD`, and no `ADMIN_TOKEN`, and insecure mode off: locked page. A local request, as defined in section 5.1, may set the password on that page. Any other request, including a phone through Tailscale Serve, must enter the single-use setup code from section 5.1 before the password form opens. No Board data is shown before that.
- A password is configured and there is no valid session: login page.
- Insecure open-admin: Board loads, with the banner in section 4.4. The banner's button opens the set-password form.

### 1.4 Route map

The app moves from hash-only views to hash routes that can carry an id. The server still serves the SPA for every non-API path. Redirects run in the client on load and on `hashchange`.

| v2 route | Screen |
| --- | --- |
| `#/work?space=:slug` | Work in that Space. Admin only. A missing `space` uses the switcher's Space |
| `#/work?view=assigned&space=:slug` | Saved view. `view` is one of `all`, `assigned`, `opened`, `groups`, `unassigned`, `queue`, `overdue`, `archived` |
| `#/work/record/:id?space=:slug` | Work with that record open. This is the webhook deep link |
| `#/work/manage` | Projects and labels manager |
| `#/members` | Member list |
| `#/members/:id` | Member page |
| `#/members/groups` | Groups tab |
| `#/members/groups/:id` | Group page |
| `#/connect` | Connect |
| `#/connect?key=:id` | Connect, that key highlighted |
| `#/settings` | Settings |
| `#/settings/:section` | Settings scrolled to `spaces`, `timezone`, `public-url`, `security`, `network`, `delivery`, `hooks`, `audit`, `backups`, `danger`, `about`, `first-run` |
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
3. If the request is HTTPS and the host is not loopback, default to Other devices. That choice uses the Public URL. If Public URL is unset, Other devices is unavailable and Connect says to set Public URL. The chooser does not fall back to the request origin.
4. The operator can override the chooser. The override is remembered in `localStorage` for that browser only.

Public URL setting:

- UI label: Public URL. Stored in `board_settings` as `public_url`.
- Setup and deploy register the reachable host. `pnpm run setup --base-url` and a Docker first boot that receives `OPEN_MCP_BASE_URL` add that host to the allowed-host list. A phone on the tailnet cannot open the Board until that host is registered. `host.docker.internal` is an allowed host for container clients.
- Environment, read at process start: `OPEN_MCP_BASE_URL`, then `OPEN_MCP_PUBLIC_URL`, then `PUBLIC_URL`. The UI value wins when it is non-empty, so an operator can fix deep links without a restart. Clearing the UI value falls back to the environment.
- Validation: absolute `http` or `https` URL, host required, no path other than `/`, no query, no fragment, no credentials. Trailing slash is stripped. `http` is accepted only for loopback, or for a private host when LAN HTTP is enabled. A public host must be `https`.
- Used for: OAuth metadata, webhook payload `record_url`, notification deep links, and the Other devices snippet when the chooser is on that option.
- Not used for: the Same machine and Container snippets. Those stay on loopback and `host.docker.internal` even when Public URL is the tailnet name. A phone opening a notification uses Public URL. A container calling MCP uses the Container endpoint.

Interaction with the rest of the server:

- LAN HTTP governs webhook *targets* (where Board POSTs). Public URL governs links *inside* payloads and the phone-facing origin. They are separate checks.
- `OPEN_MCP_TRUST_PROXY=1` makes the server honor `X-Forwarded-Proto` and `X-Forwarded-Host` when Public URL is empty and the origin must be inferred. With trust proxy off, forwarded headers are ignored for origin inference, matching the rate-limit rule. Today `publicOriginFromRequest` honors those headers even when trust proxy is off. v2 closes that gap.
- PWA manifest `start_url` and `scope` stay relative (`./` and `./`). The installed app is scoped to the origin the phone used to install it, which should be the Public URL. The manifest does not embed Public URL, so a port or proxy path change does not bake a stale absolute scope into the cached manifest. If the operator later changes Public URL, already-installed apps keep the origin they were installed from until the user reinstalls. Settings shows that warning next to Public URL.

Test connection:

- The browser calls a new admin route `POST /api/connect/test` with `{ endpoint, keyId?, secret? }`.
- The page-only secret is the value still held in the create response on that page. The browser sends it in the POST body over the admin session. The server uses it for that one initialize call, does not write it to the database, the audit log, or the backup, and does not echo it in the result. The request is covered by the Origin check in section 5.2.
- The server requests `GET {endpoint}/api/health` and, when `secret` is present, `POST {endpoint}/mcp` initialize with that bearer.
- If the secret is no longer on the page, the browser omits `secret`. The test checks health only and says the key was not re-sent.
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

A fresh install is one whose `board_settings` row `install_kind` is `fresh`. Setup writes `install_kind=fresh` only when the database was empty before setup ran. Rerunning setup to upgrade an existing database does not write `fresh` and does not restart onboarding. A Docker first boot on an empty database is also fresh. The first v2 migration persists `install_kind` when it is missing, so an install that stops on an intermediate PR still shows the wizard once the first-run screens ship. An upgrade writes `install_kind=upgrade` and does not open the wizard. Journey 2.11.

Preconditions: fresh install. The operator may arrive with no password while open admin is on, or with a password already set by setup.

1. Open the Board URL from the phone. If no password is configured and open admin is on, the Board opens on `#/first-run` with the banner. If a password is configured, the login page comes first. Input: admin password. Output: server-side session, redirect to `#/first-run`.
2. Failure: wrong password shows "Invalid credentials" and stays on login. After the per-address or global failure cap, login returns 429 with `Retry-After`. A correct password during lockout still returns 429. Recovery is journey 2.10.
3. Failure: no password and insecure mode off. Locked page. No first run until a password is set.
4. First run, step A, password if none is stored: enter the new password and confirm it. Then confirm that `OPEN_MCP_HOOK_KEY` is saved somewhere other than the backup folder, such as a password manager. The key itself is not shown again on the phone. Output: Argon2id hash saved, open admin disabled permanently, this phone stays signed in with a new session. Other open phones drop to login. Failure: passwords differ, the password is shorter than 12 characters, or the hook-key confirmation is unchecked.
5. Step B: confirm or rename the owner, confirm the Board timezone, and create or rename Spaces. The default Space can be renamed. Example names in the form placeholder are Personal and Work. Output: owner, timezone, and Space names saved.
6. Step C, path choice:
   - "Add a bot and connect it" continues to step D.
   - "I already have a client. I just need a key." skips bot creation, goes to step E with bind left optional. If setup already created a key, this path offers that key's label and says the secret was shown only during setup. The operator can create a new key if the setup secret was not saved.
7. Step D: name, handle, role, optional webhook URL. Output: bot member. Failure: duplicate handle, inline error, stay on the step.
8. Step E: create a key in the current Space, label defaulting to the bot handle, bound to that member when one was created, access read-write, all projects and labels in that Space. Output: secret shown once, copy button, warning "This key is shown once. Store it in the client. Board cannot show it again."
9. Step F: endpoint chooser and client tab. Copy snippet. Test connection. Output: the exact endpoint and result.
10. Done. First-run state `done`. Land on Work.
11. Skip, on any step after the password step: state `skipped`, land on Work. Settings shows Resume first run. Skip is unavailable until a password exists.
12. Resume: reopen `#/first-run` at the first incomplete step. Progress is stored server-side in `board_settings` key `first_run` as JSON `{ status, step, memberId, keyId, updatedAt }`. The secret is never stored in that JSON. If the operator resumes after dismissing the secret, step E says the key exists and offers Create another key.
13. Restart first run, from Settings: confirm "Restart first run? Existing members and keys stay. The guide starts again." State returns to `in_progress` at step A. The password step is skipped when a password already exists.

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

Save. An HMAC secret is generated and shown once. Test ping. The signed payload includes `space_id` and a deep link that includes the Space. Output: delivery row with status and the endpoint. Failure: URL rejected, ping timeout, non-2xx. The delivery row stays, with Retry. Retry checks that the delivery and the destination still share a Space.

### 2.6 Global hook with filters

Settings → Global hooks → Add, in the current Space. Inputs: name, URL, optional Bearer, HMAC generated by default, label filters. Save. Test. Failure: same URL rules as member webhooks. A hook with no filters receives every event in that Space. The form says that before save. A hook cannot be pointed at another Space's events.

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

Checkbox, default on: Revoke bound keys. Off means unbind, and the key actor falls back to the key label. Revoking those keys uses the same denylist routine as any other revocation. If the denylist write fails, the removal aborts and the member stays.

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

Rate-limit lockout: login returns 429. An existing server-side session still works, and `ADMIN_TOKEN` on admin routes still works. Wait for the window, or use a browser that still has the session.

Forgotten password, from the phone: the login page cannot reset it. Recovery is on the PC, section 5.1. The operator runs the local recovery command, which clears the UI password hash, signs out every session, and leaves `ADMIN_PASSWORD` as the login secret if that variable is set. Recovery does not turn open admin back on, even if `OPEN_MCP_INSECURE_OPEN_ADMIN` is still set. If `ADMIN_PASSWORD` is unset, recovery leaves the Board locked until a new password is set from a local request or with a new setup code.

Change password, from the phone, while signed in: Settings → Security → Change password. Inputs: current password, new password, confirm. Output: new hash, other devices signed out, this phone stays signed in.

Insecure mode: `OPEN_MCP_INSECURE_OPEN_ADMIN=1` opens admin with no password only while open admin has never been disabled and no UI hash and no `ADMIN_PASSWORD` exist. Saving a password sets `open_admin_disabled` and turns open admin off immediately, even if the environment flag is still set. Recovery does not clear `open_admin_disabled`. The banner button opens the set-password form. Until a password is saved, every Settings mutation is available to anyone who can reach the UI, which is why the banner stays visible.

### 2.11 Upgrade an existing install

1. Operator pulls the new version and restarts. Before the first pre-migration backup, Board creates the install id and seeds the denylist from keys already revoked in the database. The pre-migration backup header stores that install id. Then Board writes the pre-migration backup into the backup list (section 5.12). Each migration then runs in its own transaction. On success the process listens.
2. Failure: the failed migration rolls back. Earlier successful migrations in this boot stay applied. The process does not listen and exits non-zero. The log names the migration id, the error, and the backup file. The database stays on the last successfully committed schema. Restore path: start the previous Board version against that database, or restore the pre-migration backup from the backup list after starting a version that can read the backup format. Section 5.13.
3. First browser load: old hashes redirect (section 1.4). The Space switcher stays hidden because migration placed every existing row in the default Space.
4. Upgrade detection does not look at whether a member or key exists, because setup seeds both. Setup writes `install_kind=fresh` only when the database was empty before setup. Rerunning setup on an existing database leaves an existing `install_kind` unchanged, and writes `upgrade` if the marker is missing and the database already had data. A Docker first boot on an empty database writes `fresh`. The first v2 migration writes the marker when it is absent. An upgrade sets first-run to `done` and does not show the wizard.
5. What the operator sees: Work with the All chip, the same records, Members with the same people and bots, Connect with the same keys (prefix and last used already stored, access read-write, all projects and labels, default Space), Settings with existing LAN HTTP and delivery values, timezone unset until the operator confirms it. Until timezone is confirmed, due dates display in UTC and Settings shows "Confirm timezone". If the install was on open admin, the banner offers Set admin password.
6. Keys, webhooks, HMAC secrets, and MCP clients keep working. No key rotation is required by the upgrade. Existing keys gain the default Space and read-write scope during migration. Existing bots that omit `expected_version` receive the conflict error with the current version, so the bot can reload and retry. Section 5.16.
7. If the upgrade succeeds and a later problem appears, rollback is section 5.17. A pre-migration backup does not contain writes made after the upgrade.
8. Public URL: if `OPEN_MCP_BASE_URL`, `OPEN_MCP_PUBLIC_URL`, or `PUBLIC_URL` is set, Settings shows it as the environment value. The UI field is empty until the operator saves an override. Backups taken after this upgrade are encrypted full snapshots. Older redacted export files still import as redacted exports and do not restore key hashes or webhook secrets.

### 2.12 Add a second Space

1. Settings → Spaces → Add Space, or first run. Inputs: name, slug. Placeholder examples are Personal and Work. Output: empty Space with its own Inbox project. The switcher appears on phone and desktop.
2. Switch to the new Space. Work, Members, Connect, global hooks, and the delivery log show only that Space. The default Space still holds the personal bots. A write into the other Space requires switching to it first. Copying a record into another Space is an explicit admin action, section 5.11.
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
| Remove | Member page → Remove | `GET /api/directory/:id/delete-preview`, `DELETE /api/directory/:id?revoke_keys=` | `preview_delete_directory_member`, `delete_directory_member` | Section 2.8. Unassign by member id or handle. Display name only when that name is unique. When bound keys are revoked, each key id and token hash is written through the denylist routine before the member row is deleted. A failed denylist write aborts the removal. |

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
| Rename | Work → Manage | `PATCH /api/labels/:name` **new** | `rename_label` **new** | Rewrites the label on every record, rewrites matching include and exclude entries on member, group, and global subscriptions, and rewrites key label restrictions. Affected records bump `version`. |
| Delete | Work → Manage | `DELETE /api/labels/:name` **new** | `delete_label` **new** | Removes the label from records and bumps those record versions. Does not delete records. If the label was a hook's last include or last exclude, the hook is disabled, its queued deliveries are cancelled, and Settings shows a warning. If the label was a key's last restricted label, the key keeps an empty deny-all restriction and does not widen to every label. |

Rename confirm: "Rename label urgent to priority? 8 records change. 2 webhook subscriptions that include urgent or exclude -urgent change to the new name. 1 key restriction changes to the new name."

Delete confirm: "Delete label urgent? It is removed from 8 records. A hook whose last filter is this label is turned off. A key whose last allowed label is this label can see no records until you edit the key. Records stay. This cannot be undone."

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
| Revoke | Connect | `POST /api/keys/:id/revoke` | `revoke_api_key` **new** | Immediate auth failure for that secret. The denylist routine writes the key id and token hash durably before the key row is marked revoked. If that write fails, the key stays active. |
| Delete revoked | Connect | `DELETE /api/keys/:id` **new** | `delete_api_key` **new** | Row removed. Audit keeps label and prefix. The key id and token hash stay on the revoked-key denylist, so a later restore cannot revive the key |
| Rotate | Connect | `POST /api/keys/:id/rotate` **new** | `rotate_api_key` **new** | Creates the replacement. Does not revoke the old key. The later revoke of the old key uses the denylist routine. |

List responses never include the secret or the hash. They include `tokenPrefix`, and v2 adds `fingerprint`: the first 8 hex characters of SHA-256 of the stored hash, labeled as a fingerprint so it is not mistaken for the secret.

Revoke and delete confirm text: section 2.9.

### 3.7 Member and group webhooks and secrets

Edited only on the member page or the group page. REST and MCP are the member and group update routes already listed. Test: `POST /api/directory/:id/test-webhook`, `POST /api/groups/:id/test-webhook`, MCP `test_directory_webhook`, `test_group_webhook`.

New member and group webhooks generate an HMAC secret by default and show it once. The operator can clear it later.

HMAC rotate confirm: "Rotate the HMAC secret for alfred? The new secret is shown once. For 24 hours Board sends `X-Open-MCP-Signature` for the new secret and `X-Open-MCP-Signature-Previous` for the old secret, both as `sha256=<hex>` over the same timestamp and body. After that the old secret is deleted."

Disabling or deleting a hook cancels its queued deliveries. A delivery whose destination is missing or disabled is marked dead with reason `destination_unavailable`.

### 3.8 Global hooks

| Action | UI | REST | MCP |
| --- | --- | --- | --- |
| Create | Settings → Global hooks | `POST /api/hooks` | `create_global_webhook` |
| Edit | Settings → Global hooks | `PATCH /api/hooks/:id` **new** | `update_global_webhook` **new** |
| Delete | Settings → Global hooks | `DELETE /api/hooks/:id` | `delete_global_webhook` |
| Test | Settings → Global hooks | `POST /api/hooks/:id/test` | `test_global_webhook` |

Today hooks can be created and deleted, not edited. v2 adds edit so a URL or filter change does not require delete and recreate.

Delete confirm: "Delete global hook Audit log? Board stops sending events to https://hooks.example/audit and cancels its queued deliveries. Delivery history for this hook stays."

The environment firehose `OPEN_MCP_WEBHOOK_URL` is the only hook that is not a Space row. It receives events from the default Space only.

### 3.9 Settings

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Read | Settings | `GET /api/settings`, `GET /api/config` | no settings MCP tool today. `get_settings` **new** | |
| Update Public URL, LAN HTTP, delivery limits, retention | Settings | `PATCH /api/settings` | `update_settings` **new** | A Public URL change asks for confirmation that names the current phone host and the new host. Saving without that confirmation is rejected, so the change cannot lock out the phone that is making it. The new host is added to the allowed-host list. |
| Revoke grandfathered LAN HTTP | Settings → Network | `POST /api/webhooks/revoke-grandfathered-lan-http` | `revoke_grandfathered_lan_http` | Stops delivery to stored LAN HTTP targets |

Revoke confirm: "Revoke grandfathered LAN HTTP targets? 2 stored webhook URLs stop receiving deliveries until they are changed to HTTPS or LAN HTTP is turned back on."

Admin password is set and changed in Settings → Security and in first run. `POST /api/auth/password` **new** accepts the new password and confirmation. The first password may be set from a local request, during open admin, or with a valid setup-code grant when the Board is locked. Saving the password consumes that grant in the same transaction. Changing an existing password requires an admin session and the current password. MCP has no password tool, so a bot key cannot change the admin password.

Timezone and backup schedule are Settings updates on the same `PATCH /api/settings` and `update_settings` path. Changing them writes an audit row.

### 3.10 Spaces

Spaces are managed in Settings. The UI may show only the default Space until the operator adds another. The schema, API, and MCP support more than one Space from the first v2 release.

| Action | UI | REST | MCP | Side effects |
| --- | --- | --- | --- | --- |
| Create | Settings → Spaces | `POST /api/spaces` **new** | `create_space` **new**, admin token only | Creates the Space and an Inbox project inside it. Does not copy members or keys |
| Rename | Settings → Spaces | `PATCH /api/spaces/:id` **new** | `update_space` **new**, admin token only | Name and slug change. Ids of records and members stay |
| Delete | Settings → Spaces | `GET /api/spaces/:id/delete-preview` **new**, `DELETE /api/spaces/:id` **new** | `preview_delete_space`, `delete_space` **new**, both admin token only and described as destructive | Writes an encrypted Space backup first. If that backup fails, the delete aborts and nothing is removed. Then cancels in-flight deliveries, and writes only keys that are already revoked to the denylist. Active keys are not denylisted, so restoring that Space backup can recover them. Then deletes that Space's records, members, groups, projects, labels, hooks, keys, deliveries, change log, key-call log, OAuth tokens, and Space audit rows. A Board-level audit row remains. The default Space cannot be deleted. |

Create and rename require a unique slug. Handles, project slugs, group slugs, and label names are unique inside one Space and may repeat in another Space.

Delete confirm, typed with the Space name: "Delete Space Work? Type Work to confirm. Board saves an encrypted backup of this Space first, then deletes its records, members, groups, projects, labels, hooks, and API keys. Keys that were already revoked stay revoked. Active keys can be recovered by restoring that backup. Other Spaces stay. A Board audit entry remains."

Default-Space error: "The default Space cannot be deleted."

Restore of a deleted Space uses the encrypted backup. If a new Space has reused the old slug, restore stops and asks the operator to rename the new Space first. Restore recreates the original Space id. Section 5.12.

### 3.11 Key scopes

Edited on Connect, on the key row. `PATCH /api/keys/:id` and `update_api_key` accept `access` (`read` or `write`), `projectIds`, and `labelNames`. Empty project list means every project in the key's Space. Empty label list means every label in the key's Space. A restriction whose last project or last label was deleted stays restricted and matches nothing. It does not become unrestricted. A key cannot be moved to another Space. Create a new key in the other Space instead.

A restricted key that creates a record must land inside its scope. If the key has exactly one allowed project and the caller omits project, that project is used. If it has several allowed projects and the caller omits project, the create is rejected with `scope_project`. If the key has label restrictions and the caller omits labels, the record receives every restricted label. A create or update that would move the record outside the allowed projects or labels is rejected with `scope_project` or `scope_label`.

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

- SSE disconnect: header shows Reconnecting. The client retries with backoff. On reconnect it refetches the current screen. It does not replay missed UI events from memory. The UI opens `/api/events` with `fetch` streaming, not `EventSource`, so it can send `X-Open-MCP-Space`. `EventSource` cannot set that header, and a query parameter would be a second Space selector. `/api/events` sends only events for the admin's current Space, or for a key's Space. Switching Space closes the old stream and opens a new one.
- Slow request, over 1 second: the control that started it shows Working. The rest of the page stays usable.
- PWA offline: navigations show the offline page. The service worker does not serve cached API data. The offline page says Board needs a network connection and offers Retry.
- Retries: reads retry once on network failure. Writes do not auto-retry, because a second create would duplicate a record or a key.
- Optimistic updates: none for create, delete, revoke, reset, or key rotation. Those wait for the server. A status change on an open record may update the sheet immediately and roll back if the save fails, with the error shown. List chips do not change counts until the save succeeds.

### 4.3 Validation and permission errors

- Validation: 400, message next to the field, focus moves to the first invalid field.
- 401 on an admin route: session expired or signed out. Redirect to login. In-memory lists, the SSE stream, and drafts for that session are cleared. A draft is stored under its Space id, so signing back in on the same Space can offer it again. A draft from another Space is not shown.
- 400 `space_required`: an admin call omitted the Space. The UI always sends the switcher's Space.
- 403: the action is not allowed. The body includes `code`. `scope_read_only`, `scope_project`, and `scope_label` are defined in section 5.11. The message says why. Insecure mode does not produce 403 for admin routes.
- 404: the item was removed, or it belongs to another Space. The response does not say which. The screen returns to the parent list.
- 409: version conflict. The body includes the current record. The sheet shows the conflict actions in journey 2.13.
- 428: a mutating record request omitted the version. The UI always sends it. A raw client sees `version_required`.
- 429: show the wait from `Retry-After`.
- MCP errors use the codes in section 5.11. The Web UI does not call MCP.

### 4.4 Insecure open-admin banner

When `OPEN_MCP_INSECURE_OPEN_ADMIN=1`:

- Desktop: one compact line under the header. Text: "Admin is open without a password." Button: How to set a password.
- Phone: the banner stays compact and may grow past 44pt so the Set admin password button remains at least 44×44pt. It sits above the content and clear of the bottom bar. It does not cover the first card.
- The button opens the set-password form: new password and confirm. Saving the password turns open admin off and keeps this phone signed in. The form does not ask the operator to edit the environment.

---

## 5. Security, migration, and PWA

### 5.1 Admin model and sessions

- Password sources, in order: the UI hash if one is stored, otherwise `ADMIN_PASSWORD`. `ADMIN_TOKEN` is a separate machine credential for admin routes. It does not replace the UI password and is not accepted on the login form.
- The UI hash is Argon2id with memory 19456 KiB, 2 iterations, parallelism 1, and a 16-byte random salt. The stored value records the algorithm and parameters so a later release can raise them and rehash on the next successful login.
- Setting a password from first run or Settings → Security stores the hash, sets `open_admin_disabled=true`, and creates a session for the current browser. Other browsers lose access on their next request. `open_admin_disabled` stays true after recovery.
- Changing the password signs out every other session and keeps the current session.
- A request is local only when all of these are true: the socket remote address is loopback, the `Host` header is a loopback name or address, and the request has none of `Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-Port`, `Tailscale-User-Login`, `Tailscale-User-Name`, `Tailscale-User-Profile-Pic`, or `Tailscale-Headers-Info`. A loopback `Host` alone is not enough. Tailscale Serve connects from loopback and sends proxy headers, so a Serve request is never local.
- Local recovery on the PC: `pnpm run admin:recover`, run on the machine that holds the data directory. It clears the UI hash, deletes every session, and writes an audit row. It does not print or change `ADMIN_PASSWORD`, and it does not clear `open_admin_disabled`. After recovery, login uses `ADMIN_PASSWORD` if set. If that variable is unset, the Board stays locked until a password is set from a local request or with a setup code.
- Setup code: `pnpm run admin:setup-code`, run locally, prints a single-use code that expires after 10 minutes. The phone submits it to `POST /api/auth/setup-code`. Attempts use the same rate limiter as login. A valid code creates a short-lived grant for that browser only. Saving the first password consumes the grant and the code in one transaction. Submitting the code mints a grant and does not mark the code used. A failed or weak password does not use the code up. Concurrent submits of the same unused code mint only one grant. A second save with the same grant fails. A used or expired code is rejected. The code is stored hashed.
- Non-loopback bind refuses to start when there is no UI hash, no `ADMIN_PASSWORD`, and no `ADMIN_TOKEN`, unless insecure mode is on and no password exists.
- Sessions are server-side rows: id, created, last seen, expiry, user agent, and a hash of the cookie value. The cookie `omcp_admin` is HttpOnly, SameSite=Lax, and Path=/. It sets `Secure` when the allowed origin for that `Host` is HTTPS, including when Tailscale Serve terminates TLS and the Node process sees plain HTTP. Trust proxy stays off by default and is not required for the Secure flag. Expiry is 14 days and is enforced on the server. An expired row is rejected even if the browser still sends the cookie.
- Passkey registration and login are pre-session routes: `POST /api/auth/passkey/register/options`, `POST /api/auth/passkey/register`, `POST /api/auth/passkey/login/options`, and `POST /api/auth/passkey/login`. Login options and login do not require an existing session. Registration requires an admin session.
- Settings → Security lists devices and offers Sign out and Sign out all devices. Logout deletes the server row and clears the cookie.
- Passkeys are optional. After a password exists, the operator may register a platform passkey, including Face ID or a device PIN, through WebAuthn. User verification is required. The password remains the fallback. Passkey login creates the same server-side session.
- `ADMIN_TOKEN` authorizes admin routes through the `Authorization` header. It is not stored in the browser.
- A valid session or valid admin token is checked before the login rate limiter.
- Login and OAuth authorize stay 429 during lockout.
- When a password is saved, every other open phone receives 401 on its next request and drops to login.

### 5.2 CSRF, hosts, and cookies

Every browser-reachable mutation checks `Origin`, including open-admin mutations, login, logout, password set, setup-code submit, passkey routes, `/oauth/authorize` POST, and consent. The Origin must match the registered origin exactly: scheme, host, and port. A state-changing request that carries `Sec-Fetch-Site: cross-site` is rejected with 403 even when Origin matches. `same-origin`, `same-site`, `none`, and a missing header are allowed, and a missing header still goes through the existing Origin and key checks. Default ports are normalized, so `https` with port 443 and `http` with port 80 match a registered host that has no port. A missing Origin on those requests is rejected. `POST /oauth/token` and `POST /oauth/register` are server-to-server and are exempt from the Origin check. Requests authorized only by `ADMIN_TOKEN`, `MCP_TOKEN`, or an MCP key are not browser cookie requests and do not use this check.

Allowed hosts: loopback names, `host.docker.internal`, the Public URL host, the host registered by setup or deploy, and hosts listed in `OPEN_MCP_ALLOWED_HOSTS`. A request whose `Host` is outside that list is rejected with 400 before auth. Forwarded host headers are ignored while trust proxy is off. `X-Forwarded-Host` is honored only when `OPEN_MCP_TRUST_PROXY=1` and the socket peer is loopback. With that rule satisfied, the forwarded host must also be on the list.

Upgrade exception: an existing install (`install_kind=upgrade`) with no registered Public URL or non-loopback allowed host does not enforce the Host allowlist yet. The server logs a warning and Settings shows the same warning. This avoids locking a phone out of an install that was reachable before the allowlist existed. During that pending exception, a non-loopback Host still requires an `https` Origin. Loopback (`127.0.0.1`, `::1`, `localhost`) may stay on `http`. Enforcement turns on as soon as a Public URL, setup `--base-url`, or non-loopback `OPEN_MCP_ALLOWED_HOSTS` entry is registered. Fresh installs, and any install that already has a registered public host, still return 400 `host_not_allowed` for an unlisted Host.

The session cookie sets `Secure` when the allowed origin for the request `Host` is HTTPS. A Serve-style proxy test sends `Host: board.tailnet.example`, connects from loopback, and asserts the `Set-Cookie` header includes `Secure`.

### 5.3 Keys and secrets

- Key secret shown once, with Copy and the warning in journey 2.1.
- List shows prefix, fingerprint, created, last used, bound member, status.
- Webhook Bearer and HMAC secrets are write-only. The UI shows Set or Not set. HMAC generate and rotate show the new secret once.
- Secrets are encrypted at rest with `OPEN_MCP_HOOK_KEY`. The UI never receives ciphertext.
- Export excludes secrets. Section 5.5.

### 5.4 Admin audit log

New table `admin_audit_log`: `id`, `space_id`, `at`, `actor_type` (`admin_session`, `admin_token`, `mcp_token`, `api_key`), `actor_id`, `actor_label`, `action`, `entity_type`, `entity_id`, `summary`. No secrets in `summary`. Space actions store that Space's id. Board-wide actions, including login, logout, password change, open-admin mutations, Public URL, timezone, backup schedule, Space delete, Space reset, and whole-Board reset, store `space_id` `board`. `board` is an audit scope, not a Space, so deleting a Space cannot remove Board-wide history. The default Space cannot be deleted.

Recorded actions: create, edit, revoke, remove, archive, restore, purge, rotate, scope change, import, export, reset, settings change, backup success, backup failure, restore, login, logout, password set, password change, recovery, and every mutation made while open admin is on. Login failure stays in the rate-limit counters and also writes an audit row with no password material.

Actor: admin session is labeled `admin`. An API key is labeled with the key label and bound member handle when present. MCP mutations that change members, keys, hooks, or settings write the same log.

UI: Settings → Audit log. Filters: Space, actor, action, entity type, date range. Phone: cards. Desktop: table. Pages are 50 rows, cursor-based. A key cannot read the audit log. Audit is admin-only.

Retention: default 180 days, editable in Settings → Delivery next to delivery-log retention. A daily sweep deletes older rows. Minimum 7 days, maximum 3650.

REST: `GET /api/audit?actor=&action=&entity=&from=&to=&cursor=&limit=` **new**, admin only. `limit` defaults to 50 and caps at 100. The Space comes from `X-Open-MCP-Space`. The value `board` is allowed only on this route. Omitting the header returns rows from every scope.

MCP: `list_admin_audit` **new**, same filters, admin only, cursor pagination.

### 5.5 Danger zone

Export is admin-only. `GET /api/board/export?scope=space|board` takes the Space from `X-Open-MCP-Space` when scope is `space`. MCP `export_board` uses `space`. Both reject an `omcp_` key with `admin_required`. A key that needs its records uses list and search, which are filtered by Space, project, and label.

Included: format version, exported time, scope, Space ids and names, projects, labels, groups and rosters, members without webhook secrets, records including archived, comments and activity, global hook names and URLs and label filters without secrets, key metadata (id, label, note, prefix, fingerprint, status, member id, Space, access, project ids, label names, created, last used) without hashes or secrets, non-secret settings (Public URL, timezone, LAN HTTP flag, delivery limits, retention). A Space export includes only that Space's rows. A Board export includes every Space.

Record bodies and comments are exported as the stored source text. Export does not render HTML.

Excluded, and listed in the export header as excluded: API key hashes and secrets, webhook Bearer secrets, HMAC secrets, `OPEN_MCP_HOOK_KEY`, admin password, admin token, session material, OAuth tokens, VAPID private key.

Import, `POST /api/board/import` extended, MCP `import_board`:

- Dry run first: `POST /api/board/import?dry_run=1` returns counts of creates, updates, skips, and conflicts. Nothing is written.
- Validation: reject the whole file if the version is unknown, JSON is invalid, or a record is missing an id. Show the first error and the count of further errors.
- Import and purge are admin-only. A key receives `admin_required`.
- Import is one transaction. Any validation error rolls the whole import back. The upload cap is 20 MB. A larger file is rejected before parsing.
- Dry run first: `POST /api/board/import?dry_run=1` returns counts of creates, updates, skips, and conflicts. Nothing is written.
- Validation: reject the whole file if the version is unknown, JSON is invalid, or a record is missing an id. Show the first error and the count of further errors.
- Public export import is a merge. Same id and higher incoming `version` updates the row. Same id and lower incoming version keeps the existing row. Same id, same version, and different content is a conflict. The preview lists each conflict. The default keeps the existing row. The operator can choose the incoming row per conflict.
- A redacted export does not contain key hashes or webhook secrets, so importing it does not recreate them.
- Backup restore is replace, not merge. Section 5.12.
- Scope: a Space import writes only into the Space named in the request. Ids that already exist in another Space are rejected. A Board import may create missing Spaces.
- Import and restore suppress per-record webhooks. They emit one `import.completed` or `restore.completed` event for that Space after commit.
- On the phone, export and backup download use `fetch` with `X-Open-MCP-Space`, then save the response blob. A plain link cannot send that header. This works on iOS. Import uses a file picker. Restore on a fresh install uses the admin upload route in section 5.12, then the preview. The phone shows the dry-run preview before the confirm.
- The denylist header stores a random install id. Board generates it at fresh install, or once on the first v2 upgrade. Every backup header stores the same install id.
- Every denylist merge is union-only. A merge adds revocations. It never removes a revocation and never reactivates a key.
- Same-install restore: the local list's install id matches the backup's install id. Board unions the local list, the backup's recorded revocations, and the current database revocations. An unreachable mirror is ignored, and the preview shows "Revocation mirror unavailable. Restore used the local list." Keys that are not on that union stay active. A same-install rollback uses this path and always includes the current local list.
- Disaster restore: a fresh install, a mismatched install id, a missing or unreadable local list, or a genuinely pre-v2 backup restored onto a different install. A fresh install's empty list is never same-install, because its install id does not match the backup. Board unions every readable source: the local list when it is readable, the current database revocations, the encrypted mirror when it is configured and reachable, and the backup's revocations. For a pre-v2 backup, the backup source is the revoked key rows inside that backup.
- If a disaster restore has no trusted current list, because no mirror is configured or the mirror cannot be read, restored keys come back inactive unless the admin confirms. Default confirm: "Keep restored keys inactive? They stay revoked until you create new keys." The other option requires typing `REVOKE ALL`: "Restore every key from this backup as revoked? Type REVOKE ALL to confirm. No restored key will work until you create a replacement." There is no option that reactivates those keys without one of those confirms. Readable local and database revocations are still added to the union before that result is saved.
- After a disaster restore, Board saves the merged result locally under the current install's id.
- The merged denylist is applied inside the restore transaction, before commit. Any restored key whose id or token hash is on the merged list stays revoked. The preview lists those keys as "stays revoked" and names the path as same-install or disaster.
- Every undelivered delivery inside a backup, including `pending` and `retrying`, is restored as `held`. Delivered and dead rows keep their status. Held rows are not sent until an admin replays them.

Reset accepts `scope=space` or `scope=board`.

1. Confirm by typing `RESET` for the whole Board, or the Space name for a Space reset.
2. Board writes an encrypted backup into the backup list. If that backup fails, the reset aborts and no data is deleted. A Space reset backs up that Space. A Board reset backs up the whole Board.
3. Space reset: write only already-revoked keys in that Space to the denylist first. If that write fails, the reset aborts. Then, in one transaction, cancel in-flight deliveries and delete that Space's records, activity, links, deliveries, change log, key-call log, members, groups, projects, labels, hooks, keys, OAuth tokens, and Space audit rows. Active keys are not denylisted and can be recovered from the automatic backup. Reseed that Space's Inbox project. Other Spaces stay. The default Space keeps the owner member after reseed. A Board-level audit row records the reset.
4. Board reset: write only already-revoked keys to the denylist first. If that write fails, the reset aborts. Active keys stay recoverable from the automatic backup. Then, in one transaction, the same deletion across every Space, plus OAuth clients, first-run state, and extra Spaces. Reseed the default Space, the owner member, and Inbox. Board-level audit rows from before the reset stay. The reset itself is audited.
5. Survives either reset: environment variables, the UI password hash, `ADMIN_PASSWORD`, `ADMIN_TOKEN`, `MCP_TOKEN`, `OPEN_MCP_HOOK_KEY`, database files, backup files, sessions, Public URL, timezone, and the revoked-key denylist file. A Space reset does not clear Board-wide settings. A Board reset keeps the password hash so the operator is not dropped back to open admin. The denylist is not stored in the database, so reset cannot erase it.
6. Does not survive a Board reset: keys, webhooks, records, extra Spaces, first-run progress. Space audit rows are removed with their Space. Board-level audit rows stay. The encrypted backup is the recovery path.
7. After a Board reset, the next load starts first run. After a Space reset, the operator stays in that Space and sees its empty Work view.

Board reset confirm: "Reset Board? Type RESET to confirm. Board saves an encrypted backup first, then deletes every Space's records, members, groups, projects, labels, hooks, and API keys. Keys that were already revoked stay revoked. Active keys can be recovered by restoring that backup. The admin password, sessions, and environment settings stay."

Space reset confirm: "Reset Space Work? Type Work to confirm. Board saves an encrypted backup of this Space first, then deletes its records, members, groups, projects, labels, hooks, and API keys. Keys that were already revoked stay revoked. Active keys can be recovered by restoring that backup. Other Spaces stay. A Board audit entry remains."

### 5.6 LAN HTTP, rate limits, service worker

- Loopback HTTP webhook targets are always allowed. Other HTTP targets require LAN HTTP. Public hosts require HTTPS.
- Grandfathered LAN HTTP targets keep working until revoked.
- Login limiter: default 10 failures per address and 30 global per 60 seconds. Login and setup-code failures use separate buckets. Address is the socket address unless `OPEN_MCP_TRUST_PROXY=1` and the socket peer is loopback. In that case Board uses `Tailscale-User-Login` when present, otherwise the rightmost `X-Forwarded-For` hop. Forwarded headers from a non-loopback peer are ignored even when trust proxy is on. Tailscale Serve connects from loopback, so Serve installs set `OPEN_MCP_TRUST_PROXY=1`.
- REST and MCP share one limiter per key and one limiter per Space. Defaults: 120 requests per minute per key, 600 per minute per Space. Bulk, import, export, and webhook tests have separate caps: 10 bulk calls, 4 imports, 4 exports, and 10 webhook tests per minute per key or admin session.
- REST over the cap returns 429 with `Retry-After` in seconds and `{ "error": "Rate limit exceeded.", "code": "rate_limited" }`.
- MCP over the cap returns JSON-RPC `-32029`, message `Rate limit exceeded. Retry after <n> seconds.`, and `data.retry_after` set to the same seconds.
- Service worker: network-only for `/api/*`, `/mcp`, `/api/events`, `/oauth/*`, `/.well-known/*`, non-GET requests, and any request with an `Authorization` header. Cache only the shell, hashed assets, icons, manifest, and offline page. Never cache login responses or cookies.

### 5.7 API and MCP parity

Every UI mutation in section 3 has a REST route and an MCP tool, including the rows marked **new**. Read parity: lists and previews used by the UI are available to MCP. Audit, export, import, purge, backups, Spaces, and password changes are admin-only. The login session is not an MCP concept.

`/api/events`, search, chip counts, list endpoints, and the overdue sweep filter by Space. A key's search and counts also apply that key's project and label restrictions.

MCP tools that do not belong in the Web UI stay: `pickup`, `briefing`, `recall`, `open_tasks`, `search_notes`, `open_daily_note`, `list_changes`, `sweep_overdue`. The UI covers the same data through Work and Settings.

Every MCP tool description states that results are limited to the caller's Space. Admin-token MCP calls accept `space`. An `omcp_` key that passes a different `space` receives the not-found error in section 5.11. Key scope requirements are the matrix in section 5.11.

Every Space-scoped admin REST route takes the Space from one header, `X-Open-MCP-Space`. It does not take `space` or `space_id` query or body fields. A missing header returns `space_required`. MCP admin calls use the `space` argument only. A key ignores both and uses its own Space. The Web UI sends the switcher's Space in that header. The audit list may send `X-Open-MCP-Space: board`. No other route accepts `board`.

### 5.8 Data migration

Each migration is idempotent and runs inside one transaction. Before the first pre-migration backup, Board creates the install id and seeds the denylist from already-revoked keys. The pre-migration backup header stores that install id. Failure behavior is section 5.13.

- `spaces`, with the default Space `spc_default`, name `Default`, slug `default`
- `space_id` not null, foreign key to `spaces(id)`, and an index on `space_id`, added to records, members, groups, group members, projects, labels, member hooks, group hooks, global hooks, keys, deliveries, change log, key-call log, activity, links, comments, OAuth access tokens, OAuth authorization codes, and Space audit rows. Existing rows receive `spc_default`
- Composite unique keys `(space_id, id)` on members, groups, projects, and records, and composite foreign keys so assignee, group, project, parent, link, watcher, and key member must share the row's Space. A cross-Space reference returns 404
- Unique indexes become per Space: `(space_id, lower(handle))`, `(space_id, slug)` for projects and groups, `(space_id, name)` for labels
- `version integer not null default 1` on records, members, groups, projects, labels, hooks, and spaces
- Record columns `due_on date`, `due_date_only boolean`, `sla_on date`, `sla_date_only boolean`. Existing rows keep their UTC instant and `due_date_only=false`
- Key columns `access`, `project_ids`, `label_names`, `restriction_mode`. Existing keys become `write`, empty project list, empty label list, `restriction_mode=open`, default Space
- `admin_audit_log`, with Board-wide rows using scope `board`
- `admin_sessions`, `admin_password` hash row, optional `admin_passkeys`
- Revoked-key denylist path: a local PGlite install uses `<PGLITE_DATA_DIR>/revoked-keys.json`, default `.open-mcp-data/revoked-keys.json`. Postgres uses `<OPEN_MCP_STATE_DIR>/revoked-keys.json`. Docker, for either database, uses the mounted volume path `<OPEN_MCP_STATE_DIR>/revoked-keys.json`, default `/data/open-mcp/revoked-keys.json` when `OPEN_MCP_STATE_DIR` is unset. The implementation adds `revoked-keys.json`, `revoked-keys.json.enc`, and `denylist-mirror-queue.json` to `.gitignore`. Each entry is a key id and token hash. Reset, Space delete, and key delete do not remove entries.
- Fresh install creates `revoked-keys.json` as a valid empty list with a header, version, and random install id. The first v2 upgrade generates the install id and seeds the file from keys already revoked in the database before v2 writes its first pre-migration backup. That backup header stores the install id. Every later backup header stores the same install id.
- One denylist routine handles every revocation: key revoke, member removal that revokes bound keys, the revoke that follows rotation, Space reset, Space delete, and Board reset. Order: write the local denylist durably, mark the key revoked in the database, report success, and reject the key immediately. Mirror afterward. Revocation does not depend on the mirror.
- Durable local write: write a temp file, fsync the file, and rename it onto `revoked-keys.json`. On Windows, skip the directory fsync, because Node commonly cannot open or sync a directory there. If rename fails with `EPERM` or `EBUSY`, retry the rename. On other platforms, fsync the directory after rename. If the local write fails, the operation aborts and the database is unchanged.
- When `OPEN_MCP_BACKUP_MIRROR_DIR` is set, the routine then writes an encrypted `revoked-keys.json.enc` to that path. A mirror failure does not undo the revocation. The failed sync is stored in `denylist-mirror-queue.json` in the same directory as `revoked-keys.json`. The queue runs at startup and every 5 minutes. Settings shows "Revocation mirror sync pending" and the audit log records `denylist_mirror_pending` until the queue clears, then records `denylist_mirror_synced`.
- Revocation and denylist tests run on a Windows CI runner as well as the Linux runner. Those tests cover file fsync, atomic rename, `EPERM` and `EBUSY` retry, and the skipped directory fsync.
- `labels` registry, backfilled per Space from distinct record tags and subscription labels
- `board_settings` keys: `public_url`, `timezone`, `first_run`, `install_kind`, `open_admin_disabled`, `hook_key_saved`, `audit_retention_days`, `delivery_retention_days`, `backup_interval`, `backup_retention`, `backup_mirror_dir`
- The first v2 migration writes `install_kind` when it is missing: `fresh` if the database had no Board rows before that migration, otherwise `upgrade`
- `MCP_TOKEN`, when set, is bound to `OPEN_MCP_MCP_TOKEN_SPACE`, defaulting to `spc_default`. It is not Board-wide. Unsetting `MCP_TOKEN` disables it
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
- Update flow: new worker waits. UI shows "Update ready" with Reload. Reload activates the waiting worker. No silent swap while a sheet has unsaved text. On activate, caches whose names are not the current version are deleted.
- Logout, session expiry, and Space delete clear in-memory lists, close SSE, and drop drafts that belonged to the ended session. Drafts are keyed by Space id.
- When a password is saved and open admin turns off, other open phones drop to login on the next request and clear the same in-memory state.
- iOS: Add to Home Screen is required for standalone display and, later, for web push. Safari may ignore some manifest fields. apple meta tags cover that. Inputs stay at least 16px so focusing a field does not zoom the page. User zoom stays enabled.
- HTTPS is required for service worker and install, except on localhost.

### 5.10 Notifications, later phase

Not in the first v2 implementation. Recorded so the IA leaves room.

- Web push for records assigned to the Acting as member, and for handoffs addressed to that member.
- iOS 16.4 or later, and only after the Board is added to the Home Screen. The permission prompt is shown from a Settings control the user taps, never on first load.
- VAPID public key served to the browser. Private key stays in the environment, generated by setup if missing. Private key is excluded from export.
- Payload contains record title, Space id, and a deep link built from Public URL. It does not contain the record body.
- A push subscription stores the Space it was created in. Sign-out, session expiry, and Space delete remove that subscription.
- Permission denied: Settings shows how to re-enable in the browser. Board does not re-prompt on every visit.

---

### 5.11 Spaces, key scopes, and errors

Isolation:

- Records, members, groups, projects, labels, member hooks, group hooks, global hooks, keys, delivery rows, and audit rows each store exactly one `space_id`.
- An `omcp_` key is bound to one Space at creation. Every `/mcp` tool and every REST route called with that key adds `space_id = key.space_id` to the query. The client cannot widen that scope.
- An id that exists in another Space returns HTTP 404 with `{ "error": "not_found", "code": "not_found" }`. The body does not say the id exists elsewhere. MCP returns JSON-RPC error `-32004`, message `Not found.`
- The admin session and `ADMIN_TOKEN` can see every Space. A Space-scoped admin REST call that omits `X-Open-MCP-Space` returns HTTP 400 `{ "error": "Space required.", "code": "space_required" }`. A Space-scoped admin MCP call that omits `space` returns `-32602` with the same message and `data.code` `space_required`. Board-wide admin routes, including Space list, backup list, password, and settings, do not take the Space header.
- Writing into a Space requires the admin header `X-Open-MCP-Space` to match that Space. There is no silent cross-Space write.
- v2 has no cross-Space request workflow. Only an explicit admin copy moves a record into another Space: `POST /api/board/:id/copy` with `X-Open-MCP-Space` set to the source and body `target_space_id`. The copy gets a new id in the target Space's Inbox. It copies only title, body, kind, status, priority, and due date. It drops assignee, caller, project, group, watchers, parent, links, labels, comments, and activity. The source record stays. Confirm: "Copy record Fix login redirect to Space Work? The copy goes to Inbox in Work with only the title, body, kind, status, priority, and due date. Assignee, project, group, watchers, parent, links, labels, comments, and activity are not copied. The original stays in Personal." A later design may add requests, and that design must include owner approval.
- Project and label restrictions apply to record reads, changes, comments, links, subtasks, SSE events, and conflict responses. A restricted key does not receive a 409 body for a record outside its scope. That case returns 404.
- MCP admin calls authenticate with `ADMIN_TOKEN` and pass `space`. `MCP_TOKEN` is bound to one Space and behaves like a write key for that Space. It cannot pass a different `space`. A normal key that passes `space` equal to its own Space is accepted. A normal key that passes any other `space` receives `-32004`.
- An OAuth access token and its pending authorization code are bound to one Space when the operator approves consent. The consent screen names that Space. The token then follows the same Space and scope rules as an `omcp_` key.
- Assignee, group, project, parent, links, watchers, and a key's bound member must belong to the same Space as the row. The database enforces this with composite foreign keys. The API also checks before write and returns 404 for a cross-Space id.
- `/api/events`, search, chip counts, and the overdue sweep filter by Space.
- Member webhooks, group webhooks, and global hooks fire only for events in their own Space. The environment firehose `OPEN_MCP_WEBHOOK_URL` receives events from the default Space only.
- The same handle, project slug, group slug, or label name may exist in two Spaces. Inside one Space each of those names is unique.

Key scopes, enforced on `/mcp` and on REST calls that present the key:

| Access | Meaning |
| --- | --- |
| `read` | Read tools and GET routes only |
| `write` | Read and write, still limited by Space, projects, and labels |

Project restriction: when `projectIds` is non-empty, the key can see and change only records in those projects. It can list those projects and cannot create a project. Label restriction: when `labelNames` is non-empty, the key can see and change only records that carry at least one of those labels. A record with no labels is outside a label-restricted key. Both restrictions apply together when both are set. Space restriction always applies. `restriction_mode=deny_all` means a previous restriction lost its last project or label. The key then sees no records until an admin edits the scope. An empty list with `restriction_mode=open` means unrestricted inside the Space.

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
| `list_directory`, `list_groups`, `list_group_members`, `list_projects`, `list_notes`, `get_note`, `read_note`, `search_notes`, `recall`, `briefing`, `open_tasks`, `pickup`, `list_activity`, `list_record_links`, `list_subtasks`, `list_changes`, `get_settings` | read |
| `GET /api/board`, `GET /api/board/:id`, `GET /api/board/:id/activity`, `GET /api/board/:id/links`, `GET /api/board/:id/subtasks`, `GET /api/directory`, `GET /api/groups`, `GET /api/groups/:id/members`, `GET /api/projects`, `GET /api/labels`, `GET /api/changes`, `GET /api/settings`, `GET /api/events` | read |
| `create_note`, `update_note`, `append_to_note`, `add_to_named_note`, `capture`, `leave_handoff`, `claim`, `complete`, `reopen_note`, `add_comment`, `set_project`, `set_tags`, `add_watcher`, `remove_watcher`, `link_records`, `unlink_records`, `delete_note`, `restore_note`, `bulk_update_notes`, `open_daily_note` | write |
| `POST /api/board`, `PATCH /api/board/:id`, `POST /api/board/:id/comment`, `POST /api/board/:id/reopen`, `POST /api/board/:id/links`, `POST /api/board/:id/unlink`, `POST /api/board/:id/trash`, `POST /api/board/:id/restore`, `POST /api/board/bulk` | write |
| `GET /api/health`, `GET /api/config`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/setup-code`, `POST /api/auth/passkey/login/options`, `POST /api/auth/passkey/login`, `GET /oauth/authorize`, `POST /oauth/authorize`, `POST /oauth/token`, `POST /oauth/register`, `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-authorization-server` | public, not a key scope |
| `POST /api/auth/password` | local request, open-admin setup, a valid setup-code grant, or an admin session when changing an existing password |
| `POST /api/auth/passkey/register/options`, `POST /api/auth/passkey/register`, `GET /api/first-run`, `PATCH /api/first-run` | admin session |
| `GET /api/keys`, `POST /api/keys`, `PATCH /api/keys/:id`, `POST /api/keys/:id/revoke`, `DELETE /api/keys/:id`, `POST /api/keys/:id/rotate`, `POST /api/connect/test`, `GET /api/directory/:id/delete-preview`, `POST /api/directory`, `PATCH /api/directory/:id`, `DELETE /api/directory/:id`, `POST /api/directory/owner`, `POST /api/directory/:id/ping`, `POST /api/groups`, `PATCH /api/groups/:id`, `DELETE /api/groups/:id`, `POST /api/groups/:id/members`, `DELETE /api/groups/:id/members/:memberId`, `POST /api/projects`, `PATCH /api/projects/:id`, `POST /api/projects/:id/archive`, `POST /api/projects/:id/restore`, `POST /api/labels`, `PATCH /api/labels/:name`, `DELETE /api/labels/:name`, `POST /api/hooks`, `PATCH /api/hooks/:id`, `DELETE /api/hooks/:id`, `POST /api/webhooks/deliveries/:id/retry`, `POST /api/webhooks/deliveries/replay-failed`, `PATCH /api/settings`, `POST /api/webhooks/revoke-grandfathered-lan-http`, `GET /api/spaces`, `POST /api/spaces`, `PATCH /api/spaces/:id`, `GET /api/spaces/:id/delete-preview`, `DELETE /api/spaces/:id`, `GET /api/backups`, `POST /api/backups`, `GET /api/backups/:id/download`, `POST /api/backups/:id/restore`, `DELETE /api/backups/:id`, `POST /api/backups/upload`, `POST /api/board/:id/copy`, `POST /api/board/reset`, `GET /api/sessions`, `DELETE /api/sessions`, `DELETE /api/sessions/:id` | admin |
| `export_board`, `import_board`, `purge_note`, `list_admin_audit`, `list_webhook_deliveries`, `list_global_webhooks`, `preview_delete_directory_member`, `test_directory_webhook`, `test_group_webhook`, `test_global_webhook`, `sweep_overdue` | admin |
| `GET /api/board/export`, `POST /api/board/import`, `DELETE /api/board/:id`, `GET /api/audit`, `GET /api/webhooks/deliveries`, `GET /api/hooks`, `POST /api/directory/:id/test-webhook`, `POST /api/groups/:id/test-webhook`, `POST /api/hooks/:id/test`, `POST /api/board/sweep-overdue` | admin |
| `create_directory_member`, `update_directory_member`, `delete_directory_member`, `create_group`, `update_group`, `delete_group`, `add_group_member`, `remove_group_member`, `create_project`, `update_project`, `archive_project`, `restore_project`, `create_label`, `rename_label`, `delete_label`, `create_global_webhook`, `update_global_webhook`, `delete_global_webhook`, `retry_webhook_delivery`, `replay_failed_webhook_deliveries`, `revoke_grandfathered_lan_http`, `update_settings`, `create_api_key`, `update_api_key`, `revoke_api_key`, `delete_api_key`, `rotate_api_key` | admin |
| Matching admin REST routes for those tools, plus Spaces, backups, reset, and password | admin |
| `list_spaces`, `create_space`, `update_space`, `delete_space`, `preview_delete_space`, `list_backups`, `create_backup`, `restore_backup`, `delete_backup` | admin |

Anything not listed is denied. CI fails if a REST route or MCP tool has no scope entry. The public and session row is the allowlist for routes that are not key-scoped. Every other route is key-scoped or admin.

Admin-only REST or MCP called with a read-write key returns 403 `{ "error": "This action requires admin.", "code": "admin_required" }` or MCP `-32003` with `data.code` `admin_required`. A read-only key receives `scope_read_only` first.

`pickup`, `briefing`, and `open_tasks` are read tools. `claim` and `complete` are write tools. A read-only key that calls `claim` receives `scope_read_only`.

### 5.12 Scheduled backups

Settings → Backups:

- Interval: off, hourly, or daily. Default daily.
- Retention is per backup type and per Space. Scheduled and manual backups keep the newest 14 by default. `pre_restore` backups keep the newest 7. `pre_reset`, `pre_delete`, and `pre_migration` backups are protected and are not removed by retention. An admin can delete a protected backup only with the confirm "Delete protected backup from <time>? Restore will no longer be able to use this file."
- Storage: `backups/` under `PGLITE_DATA_DIR` for embedded mode, or `OPEN_MCP_BACKUP_DIR` when set. Postgres installs use the same directory. Optional second location: `OPEN_MCP_BACKUP_MIRROR_DIR`, a filesystem path such as a mounted NAS directory. After a successful local write, Board copies the encrypted file there. A mirror failure marks the backup warning in Settings and does not delete the local file. The directory is not served as static files. Download goes through an admin route.
- Public exports stay redacted. A backup is an encrypted full snapshot. It includes key hashes, webhook Bearer secrets, HMAC secrets, and the revoked-key denylist, still encrypted inside the snapshot, plus the Space data. It excludes the admin password hash, session rows, `ADMIN_TOKEN`, and `MCP_TOKEN`.
- Encryption: AES-256-GCM. The key is HKDF-SHA256 of `OPEN_MCP_HOOK_KEY` with info `open-mcp-backup-v1`. The file stores the nonce, auth tag, and `key_id`, the first 8 hex characters of SHA-256 of the hook key. A later rotation can keep the previous key in `OPEN_MCP_HOOK_KEY_PREVIOUS` so older backups still decrypt. If the matching key is lost, that backup cannot be decrypted. Settings tells the operator to store `OPEN_MCP_HOOK_KEY` separately from the backups, for example in a password manager. Setup and first run require a confirmation that the key was saved. Restore with the wrong key fails and writes nothing.
- Full backups are refused while the built-in development fallback key `open-mcp-local-dev-hook-encryption-key` is in use. Settings shows "Set OPEN_MCP_HOOK_KEY before backing up."
- Every backup is taken from one consistent snapshot: a single database transaction at repeatable-read, or the PGlite equivalent, so a backup never mixes rows from before and after a concurrent write.
- The list shows time, scope, reason (`scheduled`, `manual`, `pre_reset`, `pre_delete`, `pre_migration`, `pre_restore`), size, and protected or not.
- Actions: Download, Restore, Delete. Download uses `fetch` and saves the blob, so the Space header is sent. Restore runs a dry-run preview first. If the preview's following `pre_restore` backup fails, restore aborts. Restore replaces the target scope. It does not merge. A Space restore replaces that Space. A Board restore replaces every Space. The merged denylist is applied inside the restore transaction before commit. Every `pending` or `retrying` delivery is stored as `held`.
- Restore follows section 5.5. Same-install means the local install id matches the backup. Disaster means a fresh install, a mismatched id, a missing or unreadable local list, or a genuinely pre-v2 backup restored onto a different install. A fresh empty list is disaster, not same-install. Every merge is union-only. The UI preview names the path. A disaster merge includes any readable local list and the current database revocations.
- Phone restore on a fresh install: `POST /api/backups/upload` accepts the file from the picker, stores it in the backup list, and returns a preview id. Nothing is applied until the admin confirms the preview.
- If a deleted Space's slug was reused, Space restore stops until the operator renames the Space that now holds the slug.
- Reset, Space delete, and restore abort when their pre-backup fails.
- Failure: the backup row is marked failed, Settings shows "Backup failed" with the time and a short error, and the audit log records `backup_failed`. The Board keeps serving. The next interval tries again.
- CLI restore, for when the server will not start: `pnpm run restore -- --file <backup>`. It requires `OPEN_MCP_HOOK_KEY`, refuses to run while the server holds the data directory, decrypts, shows the preview counts, applies the denylist rules in section 5.5 inside the restore transaction, holds every `pending` or `retrying` delivery, and restores only with `--yes`. Same-install and disaster follow section 5.5. Every merge is union-only. A same-install restore ignores an unreachable mirror and prints a warning. A disaster merge includes any readable local list and the current database revocations. A disaster restore with no trusted list refuses unless `--keep-keys-inactive` or `--revoke-all-restored-keys` is passed. A fresh empty list is disaster. After a disaster restore, the CLI saves the union under the current install id. This path is tested in CI with the server stopped, including on Windows.
- Rollback to a pre-v2 version has no `held` status and does not read the denylist file. The rollback command marks every undelivered delivery `dead` with reason `held_for_replay`, and marks every denylisted key revoked in the restored database, before the old version starts. The old worker does not send those deliveries, and the old auth check rejects those keys. After a later upgrade, an admin can replay the held deliveries. Denylisted keys stay revoked.

Routes, all admin and **new**: `GET /api/backups`, `POST /api/backups`, `POST /api/backups/upload`, `GET /api/backups/:id/download`, `POST /api/backups/:id/restore?dry_run=1`, `DELETE /api/backups/:id`. MCP: `list_backups`, `create_backup`, `restore_backup`, `delete_backup`, admin token only. `restore_backup` is described as destructive.

### 5.13 Upgrade failure

Every migration runs in a transaction. There is no non-transactional migration in v2.

1. If any migration is pending, create the install id and seed the denylist from already-revoked keys if that has not happened yet, then write a `pre_migration` backup whose header stores the install id. If that backup fails, do not start migrations, do not listen, and exit non-zero with the backup error.
2. Run each pending migration in order, each in its own transaction. Commit the migration and its schema-version row together.
3. If a migration throws, roll back that transaction. Do not record the migration as applied. Do not listen. Exit non-zero. Log the migration id, the error, and the pre-migration backup path.
4. Migrations that committed earlier in the same boot stay committed. The database is on that last committed schema, never on a half-applied migration.
5. Restore path: run the previous Board version, which matches the last committed schema, or restore the pre-migration backup with the CLI in section 5.12. The backup file is listed in Settings once a Board version that knows the backup list is running. Until then the operator restores the file named in the log.
6. If migration succeeds and the new version later fails, section 5.17 is the rollback. The pre-migration backup does not include writes made after the upgrade.

### 5.14 Time zones

- Settings stores one Board timezone as an IANA name, for example `America/New_York`. First run prefills it from the browser. The operator confirms it. `OPEN_MCP_TIMEZONE` is the initial value when Settings is empty.
- `due_at` and `sla_at` are stored as UTC instants. A date-only value also stores `due_on` or `sla_on` as the original `YYYY-MM-DD` and sets `due_date_only` or `sla_date_only`. Board does not infer date-only from a midnight timestamp.
- API and MCP accept an instant with an offset or `Z`, or a date-only `YYYY-MM-DD`. A date-only due date becomes overdue at the start of the next calendar day in the Board timezone. The stored instant is that boundary in UTC. The original date stays in `due_on`.
- API and MCP return the UTC instant, the Board timezone, `due_date_only`, and `due_on`. Clients display `due_on` when `due_date_only` is true. Otherwise they display the instant in the Board timezone.
- Overdue means the stored UTC instant is at or before now, status is not done, and the record is not archived. The phone, a bot, and a webhook use that same comparison.
- Daily notes and the SLA sweep use the Board timezone to decide the current calendar day. They do not use the server's local zone or the phone's zone.
- The phone `datetime-local` input shows and edits the Board timezone. The field label includes the IANA name. The browser's own zone is not used.
- DST gap: a local time that does not exist is moved forward to the next valid instant in the Board timezone.
- DST overlap: a local time that occurs twice uses the earlier offset.
- Changing the Board timezone recomputes the UTC instant of rows with `due_date_only` or `sla_date_only` from the stored original date. Instant due dates stay unchanged. Settings says that when the timezone changes.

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

v2 moves inline style attributes into CSS so `style-src 'self'` holds. That includes the OAuth consent page, which today uses an inline `style` attribute. The consent page also follows the section 6 mobile rules: 16px inputs, 44pt targets, safe areas, and a visible focus order. `img-src` allows `data:` for the app icons only. Record bodies cannot add images.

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
- Existing bots that omit `expected_version` on other updates receive `-32009` with the current version. They reload and retry. There is no silent last-write window.

| Operation | Version required | Bumps record version |
| --- | --- | --- |
| Update fields, claim by id, complete, archive, restore, purge | Yes | Yes |
| Comment, append, `add_to_named_note` | Yes | Yes |
| Add or remove watcher, link, unlink | Yes | Yes |
| Label rename, label delete, project rename | No per-record version from the caller. The server bumps each affected record | Yes |
| Create | No | Starts at 1 |
| Claim by title | Optional | Yes on success |
| Read, search, list | No | No |

Import with the same version and different content is a conflict, section 5.5. Import is atomic and capped at 20 MB.

### 5.17 Rollout, rollback, and docs

PRs land on `dev` in this order. Each PR leaves `dev` deployable. A second Space cannot be created until Space enforcement is on `dev`.

1. PGlite transaction serialization, unique-name unassign, install id, denylist seeded from already-revoked keys, encrypted backups, the pre-migration backup, and CLI restore. The denylist and install id exist before the first pre-migration backup. No later migration PR lands before this backup path exists.
2. Space schema, default Space backfill, composite foreign keys, and Space filters on queries, SSE, search, counts, and sweeps. The current UI keeps working on the default Space through an adapter that supplies the default Space when the old UI sends no Space header. Add Space stays disabled. The pre-migration backup from PR 1 runs before this schema change.
3. Admin password hash, server-side sessions, Origin and host checks, setup code, and the open-admin to password path.
4. Key scopes, admin-only export, import, and purge, and the CI check that every route and tool has a scope.
5. Record versions, 409 conflicts, and atomic claim. Existing bots start receiving the conflict error.
6. Backup retention UI, mirror path, and phone upload. The encrypted format itself already shipped in PR 1.
7. Webhook Space payload, HMAC default and overlap, fair per-Space queues, and delivery Space checks.
8. v2 screens, first run, pagination, mobile standards, and PWA cleanup. Add Space turns on. The default-Space adapter is removed.
9. Documentation pass if any earlier PR left a doc gap. Each earlier PR still updates the docs it changes.

Rollback after a successful upgrade: export or back up with the new version first if those writes must be kept. Stop the server. Before the database is touched, `pnpm run restore -- --file <pre-migration backup> --yes --rollback-pre-v2` checks that `ADMIN_PASSWORD` or `ADMIN_TOKEN` is set. If neither is set, it aborts and prints: "Set ADMIN_PASSWORD or ADMIN_TOKEN before rollback. The previous version cannot use the v2 UI password." It then looks for `OPEN_MCP_INSECURE_OPEN_ADMIN` in the current process environment, `.env`, Windows user environment variables, Windows system environment variables, the scheduled task or service environment, and Docker Compose including `env_file`. If the flag is set in a place the command cannot clear, it aborts and prints the matching instruction:

- Process environment: "Unset OPEN_MCP_INSECURE_OPEN_ADMIN in this shell, then rerun rollback."
- `.env`: "Remove OPEN_MCP_INSECURE_OPEN_ADMIN from .env, then rerun rollback."
- Windows user environment: "Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the user environment variables, then rerun rollback."
- Windows system environment: "Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the system environment variables, then rerun rollback."
- Scheduled task or service: "Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the task or service environment, then rerun rollback."
- Docker Compose or `env_file`: "Remove OPEN_MCP_INSECURE_OPEN_ADMIN from the Compose file or its env_file, then rerun rollback."

Only after those checks pass does restore replace the database with the snapshot, including the `schema_migrations` rows that were current when the backup was taken, mark denylisted keys revoked in that database, and mark undelivered deliveries `dead` with reason `held_for_replay`. A same-install rollback follows the same-install rule. It unions the current local list, the backup's revocations, and the current database revocations. A key revoked after the backup stays revoked. Other keys stay active. The disaster path is only for a genuinely pre-v2 backup restored onto a different install. Pre-v2 does not know the v2 UI password or `open_admin_disabled`, so leaving the insecure flag set would reopen admin. Start the previous Board version only after the preflight passes. That version sees its original migration history and does not re-run migrations it already applied. Writes made after migration are not in the pre-migration backup. CI tests this full rollback: migrate, write a row, restore the pre-migration backup, confirm the insecure flag is gone from every checked location and a password or token is required, start the previous version, and assert the new row is gone and the old version serves the restored data. If the new version still starts, prefer a forward fix.

Docs updated by the PRs that change the behavior: `README.md`, `AGENTS.md`, `docs/SKILL.md`, `scripts/setup.mjs`, `.env.example`, and MCP tool descriptions. They cover Spaces, key scopes, `expected_version`, admin password, setup code, and recovery, `MCP_TOKEN` Space binding, encrypted backups, hook-key storage, and CLI restore. Setup writes `install_kind=fresh` only for an empty database.

### 5.18 Webhooks per Space

- The signed payload includes `space_id`, the Space slug, and `record_url` built from Public URL plus `#/work/record/:id?space=:slug`.
- Delivery routes are stored with `space_id`. Send, retry, and replay check that the delivery and the destination hook still share that Space. A mismatch marks the delivery dead with reason `space_mismatch`.
- Space delete and Space reset cancel in-flight retries for that Space before deleting rows.
- Import and restore suppress per-record webhooks and emit one completion event.
- Deleting a label that was a hook's last include or last exclude disables the hook, cancels its queued deliveries, and shows a warning. Delivery does not widen.
- Signature format stays the current one. `X-Open-MCP-Timestamp` is Unix seconds. `X-Open-MCP-Signature` is `sha256=<hex>`, HMAC-SHA256 over `${timestamp}.${rawBody}`. During the 24-hour overlap after rotation, Board also sends `X-Open-MCP-Signature-Previous: sha256=<hex>` over the same timestamp and body, using the previous secret. Receivers that know only the current header keep working. When the overlap ends, Board deletes the previous secret and stops sending `X-Open-MCP-Signature-Previous`.
- Disabling or deleting a hook cancels its queued deliveries. A delivery whose destination is missing or disabled is marked dead with reason `destination_unavailable`.
- The environment firehose `OPEN_MCP_WEBHOOK_URL` is an explicit exception to per-Space hook rows. It receives events from the default Space only.
- The delivery queue is fair across Spaces. Each Space has its own queue, and the worker takes one due delivery from each Space in turn. One Space cannot starve another.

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
| New admin password | password | text | next | off | off | false | new-password |
| Confirm admin password | password | text | done | off | off | false | new-password |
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
- Record, comment, audit, delivery, and change lists use cursor pagination, 50 rows per page, on REST and MCP. The cursor is opaque and includes the Space.
- Search and chip counts run on the server, inside the current Space and, for a key, inside that key's project and label scope. The budget for a search response is 300 ms on the local database.
- SSE updates patch the changed record. They do not refetch the full board on every event. A full refetch happens on reconnect. SSE is filtered by Space.

### 7.4 Testing strategy

- Unit: label rename and delete effects, export redaction, import dry run and conflict choice, Public URL validation, endpoint allowlist for Test connection, audit retention sweep, unique-name unassign, PGlite nested and concurrent transactions, service worker bypass rules, route redirects.
- Isolation: two Spaces, two keys. Each key lists only its Space. A cross-Space record, member, group, project, label, hook, key, delivery, or audit id returns 404 on REST and the MCP not-found error. Handles and labels may repeat across Spaces and may not repeat inside one Space. A hook in Space A does not fire for a record change in Space B.
- Scopes: read-only key can call read tools and cannot call write tools. Project-restricted and label-restricted keys cannot read or write outside the restriction. REST returns 403 with the codes in section 5.11. MCP returns `-32003`. Existing-key migration yields read-write, all projects, default Space. Scope changes write an audit row.
- XSS: the payload corpus in section 5.15 is stored, rendered, exported, and placed in a webhook body. Rendered HTML matches the allowlist. Export and webhook bodies contain the raw source and no script execution path on the Board origin.
- Concurrency: stale `If-Match` returns 409 with the current record. MCP stale `expected_version` returns `-32009`. Two claims on one open record: one succeeds, the other receives the claim conflict. Bulk update reports per-id conflicts and does not apply the conflicting ids.
- Time: date-only due dates, DST gap and overlap, and overdue agreement between the API, the Overdue chip, and a webhook payload.
- Backups: scheduled backup appears in the list. The encrypted file exposes no key hash, webhook secret, or record body. A decrypted restore brings back key hashes and hook secrets. Restore preview writes nothing. Restore writes a backup first. A key on the merged revoked-key denylist stays revoked after restore, including after reset, Space delete, key delete, and CLI restore. A same-install restore with the mirror offline succeeds, leaves non-revoked keys active, and shows a warning. A fresh-install restore with an empty list follows the disaster path and leaves restored keys inactive without confirmation. Space reset and Space delete denylist only keys that were already revoked. Restored `pending` and `retrying` deliveries are `held`. A pre-v2 rollback marks those rows `dead` with reason `held_for_replay`. A failed backup writes Settings state and an audit row. Pre-migration and pre-reset backups appear in the same list. Full backup is refused while the development fallback hook key is in use.
- Signatures: a current receiver that checks `X-Open-MCP-Signature: sha256=<hex>` still verifies during and after rotation. During overlap, `X-Open-MCP-Signature-Previous` uses the same `sha256=` format.
- Local detection: a loopback Host with a non-loopback socket address is not local. Setup-code attempts are rate-limited. Saving the password consumes the grant once.
- Migration failure: a forced failing migration rolls back, the process exits non-zero, and the schema version stays at the previous migration.
- Rollback: after a successful migration, restore the pre-migration backup, confirm `OPEN_MCP_INSECURE_OPEN_ADMIN` was removed and `ADMIN_PASSWORD` or `ADMIN_TOKEN` is set, start the previous version, and assert the original migration history and data. Rollback refuses to start the old version when neither secret is set. With no mirror configured, roll back after revoking one key: every other key stays active, and the revoked key stays revoked.
- Restore tests: same-install restore with the mirror offline succeeds, keys that were not revoked stay active, and the warning is shown. Fresh-install restore with an empty denylist follows the disaster path, and restored keys stay inactive without confirmation.
- Playwright desktop: each journey in section 2 that a browser can perform, including first run, key create and rotate, member remove, archive and restore, danger-zone dry run, Space create, conflict dialog, and backup restore preview.
- Playwright iPhone SE and 15 Pro Max: section 6.5, plus first run, bottom bar, record sheet, bulk select mode, compact insecure banner, and the Space switcher once a second Space exists.
- First-run E2E: setup-seeded database, open admin, set password from the phone viewport, confirm timezone, rename or add a Space, add bot, create key, copy is available, test connection against the test server, land on Work. Second run: reload resumes. Skip lands on Work. Restart from Settings returns to step A.
- Dead-button crawl: every button, tab, chip, and link on Work, Members, Connect, Settings, first run, and login either changes state, navigates, or is disabled with a visible reason.
- CI: typecheck, unit tests, build, Playwright. A v2 PR is not ready until those pass. Security tests are part of CI acceptance: Space isolation, scope denial, unlisted route denial, CSRF Origin, host allowlist, Serve-style proxy Secure cookie, local-request detection, recovery that does not reopen admin, XSS corpus, encrypted backup opacity, decrypted restore of keys and hooks, CLI restore with the server stopped, full rollback to the previous version, open-admin to password, session expiry, and rate-limit 429. Revocation and denylist tests also run on a Windows runner.
- Adversarial cases: cross-Space assignee and link, admin call with no Space, `MCP_TOKEN` used against another Space, label delete that would widen a key or a hook, import over 20 MB, restore when the slug was reused, webhook retry after Space delete, and a phone download and upload of a backup.
- PWA tests: logout clears memory and SSE, drafts stay inside their Space, old caches are deleted on update, a second phone drops to login after the password is saved, and a push subscription is removed on sign-out.
- First-run E2E uses a database that was empty before setup, and still shows the wizard because `install_kind` is `fresh`. Rerunning setup on that database does not restart onboarding after first run is done. An upgraded database does not show the wizard.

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
| Admin password | Set and change from the phone | Gap | Gap | Gap | N/A |
| Session | Device list and sign out all | Gap | Gap | Gap | N/A |
| Backup | Encrypted restore and CLI restore | Gap | Gap | Gap | Gap |

v2 is done for CRUD when every Gap in this matrix is Y, on both desktop and phone, with the confirm text in section 3. Isolation, scope, XSS, concurrency, backup, migration-failure, timezone, auth, CSRF, and rate-limit tests in section 7.4 must also pass.

---

## 10. Self-critique

The changelog below records the passes. Each finding was resolved in the body before this document was pushed.

### Open questions for the owner

None. Decisions that could have been questions are recorded in the body: UI Public URL overrides environment, the UI password hash overrides `ADMIN_PASSWORD`, backups are encrypted with a key derived from `OPEN_MCP_HOOK_KEY` and that key is stored separately from the backups, public exports stay redacted, backup restore replaces and keeps current key revocations, export import merges, the default Space cannot be deleted, `MCP_TOKEN` is bound to one Space, cross-Space copy is an explicit admin action, web push is a later phase, projects are archived and kept, permanent record delete is allowed only from Archived, record images are not rendered, migrations are transactional with a pre-migration backup, and date-only due dates store the original date.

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

### Pass 9 — review pass 2 items

Found:

- The phone could not set the admin password, and open admin had no tested exit.
- Backups were redacted like exports, so restore could not bring back key hashes or webhook secrets.
- Space isolation missed composite references, SSE, search, counts, sweeps, and the omitted-Space error.
- Export, import, purge, and several tools were missing from the scope matrix.
- First run treated a setup-seeded database as an upgrade.
- Webhooks, CSRF, sessions, pagination, rate limits, PWA cleanup, and date-only storage were incomplete.

Resolved: sections 2.1, 2.10, 5.1, 5.2, 5.5, 5.11, 5.12, 5.14, 5.17, and 5.18, plus the matching screen, journey, state, migration, test, and matrix updates.

### Pass 10 — contradictions after those edits

Found:

- The scope rule said anything unlisted is denied, but the matrix omitted activity, comments, links, keys, auth, and Space routes. CI would have denied the UI itself.
- Webhook deep links included `space`, but the route map did not.
- Settings listed Resume and Restart first run, but the route map had no `first-run` section.
- Upgrade detection could mark a setup-created database as an upgrade, because setup also writes schema-version rows.
- `revoke_grandfathered_lan_http` and `list_spaces` were missing from the matrix.

Resolved: matrix completed, including a public and session allowlist. Routes carry `space`. Settings route includes `first-run`. Setup writes `install_kind=fresh` after migrations. The two missing tools were added.

### Pass 11 — phone, recovery, and restore edges

Found:

- Test connection still did not say how a page-only secret reaches the server without being stored.
- The phone banner height rule could clip the password button.
- Add Space disappeared when the switcher was hidden.
- Date-only due dates were inferred from midnight.
- A successful upgrade followed by a later failure had no rollback that mentioned post-migration writes.
- Backup key loss, slug reuse on Space restore, and CLI restore with the server stopped needed explicit failure behavior.

Resolved: section 1.6 sends the page secret once and does not store it. The banner may grow so the button fits. Add Space stays in Settings and first run. Date-only values store the original date. Section 5.17 defines rollback and the lost-write warning. Section 5.12 defines key loss, slug reuse, and CLI restore. No open question remained that the plan could decide.

### Pass 12 — review pass 3 items

Found:

- Schema migrations in PRs 2 through 5 landed before encrypted backups.
- The phone endpoint chooser could fall back to a request origin that the host allowlist rejects.
- Recovery could reopen admin, and Serve requests from loopback could count as local.
- The backup key guidance stored the key beside the backups.
- Replace restore could revive revoked keys and replay pending deliveries.
- Space-lead requests had no schema or approval path.
- The scope table mixed public and session routes, and Space selection used more than one parameter.
- A duplicate first-run wizard remained, and setup could mark an upgrade as fresh.
- HMAC overlap did not say that Board sends both signatures.

Resolved: sections 1.3, 1.6, 2.1, 2.10, 2.11, 2.12, 3.4, 3.7, 3.8, 3.9, 5.1, 5.2, 5.5, 5.7, 5.8, 5.11, 5.12, 5.17, 5.18, and 7.4.

### Pass 13 — contradictions after those edits

Found:

- Audit and export still selected a Space with query parameters after the plan chose one header.
- Section 5.11 still described the omitted Space as `space` on REST.
- First-run skip still treated loopback as enough to skip the password.
- Label delete disabled a hook but did not say its queued deliveries are cancelled.
- The duplicate wizard removal left the next heading attached to the previous paragraph.

Resolved: audit and export use `X-Open-MCP-Space`. REST omission refers to that header. Skip requires a password. Label delete cancels queued deliveries. The heading spacing is restored.

### Pass 14 — restore, rollback, and host edges

Found:

- Rollback had to restore the original migration history, not only the data.
- A phone on a fresh install needed an upload route before restore preview.
- The development fallback hook key had to block full backups.
- `board` had to stay limited to the audit table and the audit list.
- Project and label restrictions had to cover conflict responses, or a 409 could leak a record outside the key's scope.

Resolved: section 5.17 restores `schema_migrations` and requires a full rollback test. Section 5.12 adds upload-and-preview and refuses the fallback key. Section 5.11 limits `board` to audit and returns 404 for an out-of-scope conflict. No open question remained that the plan could decide.

### Pass 15 — the seven remaining bugs

Found:

- The overlap signature format did not match the current `sha256=` header.
- Reset, Space delete, and key delete could erase a revocation that an older backup would restore.
- Rollback to pre-v2 could reopen admin if the insecure flag was still set.
- `EventSource` and plain downloads cannot send the Space header.
- Local detection trusted Host without the socket address, and setup-code grants were not consumed atomically.
- Space copy did not say which fields are dropped.
- Restore held only pending deliveries, and pre-v2 has no held status.

Resolved: sections 3.6, 3.7, 3.9, 4.2, 5.1, 5.5, 5.8, 5.11, 5.12, 5.17, 5.18, and 7.4.

### Pass 16 — denylist gaps after the first fix

Found:

- Revoke itself did not say it writes the denylist.
- Space reset, Board reset, and Space delete removed key rows without recording those hashes.
- Pre-v2 does not read `revoked-keys.json`, so applying the file during rollback would not stop the old version from accepting a restored key.

Resolved: revoke, reset, and Space delete append ids and hashes. Pre-v2 rollback marks denylisted keys revoked in the restored database before the old version starts.

### Pass 17 — signature, download, and delivery consistency

Found:

- The HMAC rotate confirm still had to match the `sha256=` format used in 5.18.
- Phone export text still described a browser download that cannot send the Space header.
- CLI restore and the backup test list had to mention `retrying` as well as `pending`.
- Rollback had to refuse to start the old version when neither `ADMIN_PASSWORD` nor `ADMIN_TOKEN` is set.

Resolved: rotate confirm, phone download, CLI restore, backup tests, and the rollback refusal all match those rules. No open question remained that the plan could decide.

### Pass 18 — denylist recovery, durable writes, Space reset, and rollback preflight

Found:

- The denylist had no exact path, mirror, or merge rule, and a missing file could be read as empty.
- Revocation was not one durable routine, and restore applied the list after the snapshot write.
- Space reset and delete denylisted active keys, so a Space backup could not recover them.
- Rollback checked the insecure flag only in `.env`, and only after restore had started.

Resolved: sections 2.8, 3.1, 3.6, 3.10, 5.5, 5.8, 5.12, and 5.17.

### Pass 19 — path and reset consistency

Found:

- Docker PGlite would have used a different denylist path from other Docker installs.
- Board reset still needed the same rule as Space reset: denylist only keys that were already revoked, and say so in the confirm text.
- CLI restore needed explicit flags for an untrusted list, and a missing file still had to be refused.

Resolved: Docker always uses the state volume. Board reset matches Space reset. CLI restore requires `--keep-keys-inactive` or `--revoke-all-restored-keys` when the list is untrusted.

### Pass 20 — untrusted restore options and preflight order

Found:

- The untrusted-list confirms had to be exact, and neither option may reactivate a restored key.
- Rollback preflight had to finish before any database write, with one instruction per location where the insecure flag can hide.
- Member removal had to abort when the denylist write fails.

Resolved: section 5.5 states both confirms. Section 5.17 checks credentials and every insecure-flag location before touching the database. Member removal aborts if the denylist write fails. No open question remained that the plan could decide.

### Pass 21 — mirror independence, normal restore, and Windows

Found:

- Revocation aborted when the mirror failed, so a NAS outage could block revoking a key.
- Restore treated a fresh empty list, a same-install restore, and a missing mirror as untrusted, which would inactivate every key.
- Full backups did not say they include the denylist.
- The durable write required a directory fsync that Windows often cannot do.

Resolved: sections 5.5, 5.8, 5.12, 5.17, and 7.4.

### Pass 22 — leftover abort and missing-list wording

Found:

- The old rule that a mirror failure aborts revocation had to be gone from every section.
- CLI restore still said it merges sources without distinguishing a same-install restore.
- The mirror retry queue needed a gitignore entry beside the denylist files.
- Pre-v2 rollback needed to say it uses revoked key rows from the backup.

Resolved: mirror failure queues a retry and does not undo revocation. CLI restore follows section 5.5. The queue file is gitignored. Rollback names the pre-v2 backup source.

### Pass 23 — trusted empty list and Windows CI

Found:

- A valid empty denylist created at fresh install had to stay distinct from a missing file.
- A configured but unreachable mirror had to stay on the untrusted path, while a never-configured mirror is skipped.
- Windows tests had to cover rename retries and the skipped directory fsync, and CI had to name the Windows runner.

Resolved: sections 5.5, 5.8, 5.12, and 7.4 state those cases. No open question remained that the plan could decide.

### Pass 24 — same-install and disaster restore

Found:

- Same-install restore still depended on a vague "current local list" rule, and an unreachable mirror could still force keys inactive.
- A fresh install's empty list could be treated as trusted even though it does not belong to the backup's install.
- UI preview, CLI restore, rollback, and tests did not all use the same two paths.

Resolved: the denylist and every backup carry an install id. Same-install merges the local list, backup revocations, and current database revocations, and ignores an unreachable mirror with a warning. Disaster merges the mirror and backup revocations, leaves keys inactive without a trusted list unless the admin confirms, then saves the result under the new install id. A fresh empty list is disaster. The two restore tests are in section 7.4.

### Pass 25 — rollback install id and union-only disaster merge

Found:

- The pre-migration backup could be written before the install id existed, so a same-install rollback would be treated as disaster and deactivate every key when no mirror was configured.
- A stale mirror on that disaster path could also miss keys revoked during v2.
- Disaster merge did not always include a readable local list and current database revocations before overwriting the local file.

Resolved: the install id and seeded denylist are created before the first pre-migration backup, and that backup header stores the id. Same-install rollback unions the current local list, backup revocations, and database revocations. Disaster merge always unions any readable local list and current database revocations with the mirror and backup. Merges are union-only. The rollback test covers no mirror and a key revoked after the backup. The disaster path remains only for a genuinely pre-v2 backup restored onto a different install.
