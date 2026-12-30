import {
  ApiKeyStore,
  KeyDeleteError,
  NOT_FOUND,
  ScopeError,
  defineToolModule,
  type JsonSchema,
  type McpCallContext,
  type McpToolDefinition,
  type McpToolModule,
  type McpToolResult,
} from "@open-mcp/core";
import { parseWatchList, parseWebhookEvents } from "./directory.js";
import { parseLabelFilters } from "./labels.js";
import { alreadyShipped, namesPerson, normalizeTags, slugify, titleScore } from "./match.js";
import { ImportValidationError, type NotesStore } from "./store.js";
import type { BoardNote, MutationActorInput } from "./types.js";
import { parseVersionValue, VersionConflictError, VersionRequiredError } from "./versions.js";
import {
  applyCreateDefaults,
  assertMoveAllowed,
  assertNoteVisible,
  noteVisible,
  redactConflictPayload,
  redactDeliveryPayloadJson,
  redactNoteGraph,
  redactVisibleNotes,
  scopeFromIdentity,
  visibleNoteIds,
} from "./key-scope.js";

type Args = Record<string, unknown>;

const str = { type: "string" };

function schema(properties: Record<string, unknown>, required?: string[]): JsonSchema {
  return {
    type: "object",
    properties,
    additionalProperties: false,
    ...(required ? { required } : {}),
  };
}

function cut(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function need(args: Args, key: string, max: number): string {
  const val = cut(args[key], max);
  if (!val) throw new Error(`${key} is required`);
  return val;
}

function optional(args: Args, key: string, max: number): string {
  return cut(args[key], max);
}

function titleOf(note: BoardNote): string {
  return note.title.trim() || "Untitled";
}

function snippet(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > 140 ? `${flat.slice(0, 140)}…` : flat;
}

function waitingOn(note: BoardNote): boolean {
  return Boolean(note.body.trim()) && !alreadyShipped(note);
}

function memberLabel(note: BoardNote, which: "caller" | "assignedTo"): string {
  const member = which === "caller" ? note.caller : note.assignedTo;
  if (member) return `${member.name} (@${member.handle})`;
  if (which === "assignedTo") return note.claimedBy;
  return note.source;
}

function lineFor(note: BoardNote): string {
  const tags = note.tags.length ? `\n  tags: ${note.tags.join(", ")}` : "";
  const who = note.audience ? `\n  for: ${note.audience}` : "";
  const caller = memberLabel(note, "caller");
  const assigned = memberLabel(note, "assignedTo");
  const watch = note.watchers.length ? `\n  watch_list: ${note.watchers.map((m) => m.handle).join(", ")}` : "";
  const claimed = note.claimedBy ? `\n  claimed_by: ${note.claimedBy}` : "";
  const status = note.kind === "note" && !note.status ? "" : `\n  status: ${note.status || "open"}`;
  return `- ${titleOf(note)}\n  id: ${note.id}\n  space_id: ${note.spaceId}\n  space_slug: ${note.spaceSlug}\n  version: ${note.version}\n  project: ${note.project || "Unsorted"}\n  folder: ${note.folder || "Notes"}\n  source: ${note.source || "Unknown"}${caller ? `\n  caller: ${caller}` : ""}${assigned ? `\n  assigned_to: ${assigned}` : ""}${who}${status}${claimed}${watch}${tags}\n  updated: ${note.updatedAt}\n  preview: ${snippet(note.body) || "Empty"}`;
}

function formatFullNote(note: BoardNote): string {
  const lines = [
    `# ${titleOf(note)}`,
    `id: ${note.id}`,
    `space_id: ${note.spaceId}`,
    `space_slug: ${note.spaceSlug}`,
    `project: ${note.project || "Unsorted"}`,
    `folder: ${note.folder || "Notes"}`,
    `kind: ${note.kind}`,
    `source: ${note.source || "Unknown"}`,
  ];
  if (note.caller) lines.push(`caller: ${note.caller.name} (@${note.caller.handle})`);
  else if (note.callerId) lines.push(`caller_id: ${note.callerId}`);
  if (note.assignedTo) lines.push(`assigned_to: ${note.assignedTo.name} (@${note.assignedTo.handle})`);
  else if (note.assignedToId) lines.push(`assigned_to_id: ${note.assignedToId}`);
  if (note.watchers.length) lines.push(`watch_list: ${note.watchers.map((m) => `@${m.handle}`).join(", ")}`);
  if (note.audience) lines.push(`for: ${note.audience}`);
  if (note.status) lines.push(`status: ${note.status}`);
  if (note.priority) lines.push(`priority: ${note.priority}`);
  if (note.claimedBy) lines.push(`claimed_by: ${note.claimedBy}`);
  if (note.tags.length) lines.push(`tags: ${note.tags.join(", ")}`);
  if (note.parentId) lines.push(`parent_id: ${note.parentId}`);
  if (note.dueAt) lines.push(`due_at: ${note.dueAt}`);
  if (note.slaAt) lines.push(`sla_at: ${note.slaAt}`);
  if (note.blockedBy.length) lines.push(`blocked_by: ${note.blockedBy.map((item) => item.id).join(", ")}`);
  if (note.relatedTo.length) lines.push(`related_to: ${note.relatedTo.map((item) => item.id).join(", ")}`);
  if (note.subtaskCount) lines.push(`subtasks: ${note.subtaskCount}`);
  if (note.trashedAt) lines.push(`trashed_at: ${note.trashedAt}`);
  lines.push(`version: ${note.version}`);
  lines.push(`created: ${note.createdAt}`);
  lines.push(`updated: ${note.updatedAt}`);
  lines.push("", note.body || "(empty)");
  return lines.join("\n");
}

function matchesByName(notes: BoardNote[], query: string): BoardNote[] {
  return notes
    .filter((note) => !note.trashedAt)
    .map((note) => ({ note, score: titleScore(note.title, query) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.note);
}

async function scopedCandidates(
  store: NotesStore,
  ctx: McpCallContext | undefined,
  includeTrashed: boolean,
): Promise<{ notes: BoardNote[]; scope: ReturnType<typeof scopeFromIdentity>; projects: Awaited<ReturnType<NotesStore["listProjects"]>> }> {
  const scope = ctx ? scopeFromIdentity(ctx.identity) : null;
  const projects = await store.listProjects(true);
  let notes = await store.listAllNotes(includeTrashed);
  if (scope) notes = notes.filter((note) => noteVisible(note, scope, projects));
  return { notes, scope, projects };
}

async function resolveNoteByNameOrId(
  store: NotesStore,
  nameOrId: string,
  project?: string,
  ctx?: McpCallContext,
): Promise<BoardNote> {
  const { notes: visible, scope, projects } = await scopedCandidates(store, ctx, false);
  const byId = visible.find((note) => note.id === nameOrId && !note.trashedAt);
  if (byId) return assertNoteVisible(byId, scope, projects);

  let notes = visible;
  if (project) {
    const pSlug = slugify(project);
    notes = notes.filter((n) => slugify(n.project) === pSlug);
  }
  const exact = notes.find((note) => note.id === nameOrId || note.title.toLowerCase() === nameOrId.trim().toLowerCase());
  if (exact) return assertNoteVisible(exact, scope, projects);
  const idShaped = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(nameOrId) || /^(note|member|group|project|hook|key|del)-/i.test(nameOrId);
  if (idShaped) {
    throw new Error(`Note not found: ${nameOrId}`);
  }
  const matches = matchesByName(notes, nameOrId);
  if (matches.length === 0) throw new Error(`Note not found: ${nameOrId}`);
  return assertNoteVisible(matches[0], scope, projects);
}

async function hiddenTitleMatch(
  store: NotesStore,
  name: string,
  ctx: McpCallContext,
): Promise<boolean> {
  const { notes: visible } = await scopedCandidates(store, ctx, true);
  const visibleIds = new Set(visible.map((note) => note.id));
  const hidden = (await store.listAllNotes(true)).filter((note) => !visibleIds.has(note.id) && !note.trashedAt);
  const exact = hidden.some((note) => note.id === name || note.title.toLowerCase() === name.trim().toLowerCase());
  if (exact) return true;
  return matchesByName(hidden, name).length > 0;
}

async function findScopedNoteByName(
  store: NotesStore,
  name: string,
  ctx: McpCallContext,
  project?: string,
): Promise<BoardNote | null> {
  const { notes, scope, projects } = await scopedCandidates(store, ctx, false);
  const pool = project ? notes.filter((note) => slugify(note.project) === slugify(project)) : notes;
  const exact = pool.find((note) => note.id === name || note.title.toLowerCase() === name.trim().toLowerCase());
  if (exact) return assertNoteVisible(exact, scope, projects);
  const match = matchesByName(pool, name)[0];
  return match ? assertNoteVisible(match, scope, projects) : null;
}

async function assertReferencedNotesVisible(
  store: NotesStore,
  ctx: McpCallContext,
  ids: Array<string | undefined>,
): Promise<void> {
  const scope = scopeFromIdentity(ctx.identity);
  if (!scope) return;
  const projects = await store.listProjects(true);
  for (const raw of ids) {
    const id = String(raw ?? "").trim();
    if (!id) continue;
    const note = await store.getNoteById(id);
    assertNoteVisible(note, scope, projects);
  }
}

async function scopeGuardFor(store: NotesStore, ctx: McpCallContext) {
  const scope = scopeFromIdentity(ctx.identity);
  if (!scope) return undefined;
  const projects = await store.listProjects(true);
  return (next: { project: string; tags: string[]; audience: string }) => assertMoveAllowed(scope, next, projects);
}

function openChecklistLines(notes: BoardNote[]): string[] {
  const lines: string[] = [];
  for (const note of notes) {
    if (note.trashedAt) continue;
    for (const line of note.body.split("\n")) {
      const match = /^(\s*)- \[ \] (.+)$/.exec(line);
      if (!match) continue;
      lines.push(`${match[2].trim()} (${titleOf(note)})`);
      if (lines.length >= 20) return lines;
    }
  }
  return lines;
}

function callerLabel(ctx: McpCallContext): string {
  return ctx.identity.label || ctx.identity.id || "agent";
}

export const ACTOR_OVERRIDE_FORBIDDEN = "actor_override_forbidden";

async function assertBoundKeyActor(args: Args, ctx: McpCallContext, store: NotesStore): Promise<void> {
  const boundId = ctx.identity.memberId?.trim();
  if (!boundId) return;
  const actorId = optional(args, "actor_id", 120);
  const actorHandle = optional(args, "actor_handle", 80);
  const actor = optional(args, "actor", 80);
  if (!actorId && !actorHandle && !actor) return;
  const member = await store.findMember(actorId || actorHandle || actor);
  if (!member || member.id !== boundId) {
    throw new Error(ACTOR_OVERRIDE_FORBIDDEN);
  }
}

async function actorFrom(args: Args, ctx: McpCallContext, store: NotesStore): Promise<MutationActorInput> {
  await assertBoundKeyActor(args, ctx, store);
  const actorId = optional(args, "actor_id", 120) || undefined;
  const actorHandle = optional(args, "actor_handle", 80) || undefined;
  const actor = optional(args, "actor", 80) || undefined;
  if (actorId || actorHandle || actor) {
    return { actorId, actorHandle, actor: actor || callerLabel(ctx) };
  }
  if (ctx.identity.memberId) {
    return { actorId: ctx.identity.memberId, actor: callerLabel(ctx) };
  }
  return { actor: callerLabel(ctx) };
}

async function requireVisibleNote(store: NotesStore, id: string, ctx: McpCallContext): Promise<BoardNote> {
  const note = await store.getNoteById(id);
  const scope = scopeFromIdentity(ctx.identity);
  if (!scope) {
    if (!note) throw new Error(`Note not found: ${id}`);
    return note;
  }
  const projects = await store.listProjects(true);
  return assertNoteVisible(note, scope, projects);
}

async function requireNoteVersion(
  store: NotesStore,
  note: BoardNote,
  args: Args,
  optional = false,
): Promise<number | undefined> {
  const expected = parseVersionValue(args.expected_version ?? args.expectedVersion);
  if (expected == null) {
    if (optional) return undefined;
    throw new VersionRequiredError();
  }
  if (expected !== note.version) throw new VersionConflictError(note, note.version);
  return expected;
}

async function requireEntityVersion<T extends { version: number }>(
  entity: T | null,
  args: Args,
  missing: string,
): Promise<number> {
  if (!entity) throw new Error(missing);
  const expected = parseVersionValue(args.expected_version ?? args.expectedVersion);
  if (expected == null) throw new VersionRequiredError();
  if (expected !== entity.version) throw new VersionConflictError(entity, entity.version);
  return expected;
}

async function resolveClaimActor(args: Args, ctx: McpCallContext, store: NotesStore): Promise<MutationActorInput & { actor: string; actorId: string }> {
  await assertBoundKeyActor(args, ctx, store);
  const actorId = optional(args, "actor_id", 120);
  const actorHandle = optional(args, "actor_handle", 80);
  const actor = optional(args, "actor", 80);
  if (actorId || actorHandle || actor) {
    const member = await store.findMember(actorId || actorHandle || actor);
    if (!member) {
      throw new Error("Pass a Directory member as actor, actor_id, or actor_handle.");
    }
    return { actorId: member.id, actorHandle: member.handle, actor: member.handle };
  }
  if (ctx.identity.memberId) {
    const member = await store.getMemberById(ctx.identity.memberId);
    if (!member) {
      throw new Error("This API key is bound to a Directory member that is missing in this Space. Rebind the key or pass actor.");
    }
    return { actorId: member.id, actorHandle: member.handle, actor: member.handle };
  }
  throw new Error("This API key is not bound to a Directory member. Pass actor, actor_id, or actor_handle, or bind the key to a member.");
}

function ownershipFrom(args: Args): {
  caller?: string;
  callerId?: string;
  assignedTo?: string;
  assignedToId?: string;
  watchList?: string[];
  audience?: string;
} {
  const watchRaw = args.watch_list ?? args.watchList;
  return {
    caller: optional(args, "caller", 80) || undefined,
    callerId: optional(args, "caller_id", 120) || undefined,
    assignedTo: optional(args, "assigned_to", 80) || undefined,
    assignedToId: optional(args, "assigned_to_id", 120) || undefined,
    watchList: watchRaw !== undefined ? parseWatchList(watchRaw) : undefined,
    audience: optional(args, "for", 80) || optional(args, "group", 80) || undefined,
  };
}

function matchesAssignee(note: BoardNote, target: string): boolean {
  if (namesPerson(note.audience, target)) return true;
  if (note.assignedTo && (namesPerson(note.assignedTo.name, target) || namesPerson(note.assignedTo.handle, target))) {
    return true;
  }
  if (note.claimedBy && namesPerson(note.claimedBy, target)) return true;
  return false;
}

export function createNotesToolModule(store: NotesStore, keys?: ApiKeyStore): McpToolModule {
  const tools: McpToolDefinition[] = [
    // 1. pickup
    {
      name: "pickup",
      description:
        "Return open handoffs assigned to this caller, a Directory member, or an optional assignment group. Prefer assigned_to / Directory handles. Skips empty and already completed cards. Webhook routing notifies assignees automatically; polling is optional.",
      inputSchema: schema({
        project: { ...str, description: "Optional project name to filter by." },
        for: { ...str, description: "Directory member handle/name or optional assignment group. Defaults to caller's key label." },
        assigned_to: { ...str, description: "Directory member id, handle, or name." },
      }),
      async handler(args, ctx): Promise<McpToolResult> {
        const target = optional(args, "assigned_to", 80) || optional(args, "for", 80) || callerLabel(ctx);
        const project = optional(args, "project", 80);
        const projectSlug = project ? slugify(project) : "";

        let notes = await store.listAllNotes(false);
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          notes = notes.filter((note) => noteVisible(note, scope, projects));
        }
        const waiting = notes.filter((note) => {
          if (note.kind === "note") return false;
          if (!waitingOn(note)) return false;
          if (!matchesAssignee(note, target)) return false;
          if (projectSlug && slugify(note.project) !== projectSlug) return false;
          return true;
        });

        if (waiting.length === 0) {
          return { text: `No open handoffs waiting for ${target}${project ? ` in ${project}` : ""}.` };
        }
        return {
          text: `Open handoffs for ${target} (${waiting.length}):\n\n${waiting.map(lineFor).join("\n\n")}`,
          target,
        };
      },
    },

    // 2. leave_handoff
    {
      name: "leave_handoff",
      description:
        "Create a handoff for a Directory member (assigned_to) or optional assignment group (for). Assignment Group is optional for 1-to-1 bot/human handoffs. Creating or assigning fires the assignee webhook unless the actor assigned it to themselves. Project defaults to Inbox.",
      inputSchema: schema(
        {
          project: { ...str, description: "Optional project name (defaults to Inbox when omitted)." },
          title: str,
          body: { ...str, description: "Full handoff document or instructions." },
          for: { ...str, description: "Optional assignment group, or a Directory member handle/name." },
          assigned_to: { ...str, description: "Directory member id, handle, or name who owns the work." },
          assigned_to_id: str,
          caller: { ...str, description: "Directory member who opened/requested the record. Defaults to the actor." },
          caller_id: str,
          watch_list: { type: "array", items: str, description: "Directory member ids or handles to notify on status/comments." },
          actor: { ...str, description: "Acting Directory member handle or name. Self-actions never webhook the actor." },
          actor_id: str,
          left_to_do: { ...str, description: "Optional open steps, one per line." },
        },
        ["title", "body"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const project = optional(args, "project", 80);
        const title = need(args, "title", 200);
        const rawBody = need(args, "body", 90_000);
        const ownership = ownershipFrom(args);
        const targetFor = ownership.audience || ownership.assignedTo || ownership.assignedToId || "";
        if (!targetFor) throw new Error("assigned_to or for is required");
        const leftToDo = optional(args, "left_to_do", 10_000);

        const body = leftToDo
          ? `${rawBody.trimEnd()}\n\n## Left to do\n${leftToDo
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
              .map((l) => (l.startsWith("- ") ? l : `- [ ] ${l}`))
              .join("\n")}`
          : rawBody;

        const note = await store.createNote({
          title,
          body,
          project,
          folder: "Handoff",
          source: callerLabel(ctx),
          scopeGuard: await scopeGuardFor(store, ctx),
          tags: ["handoff"],
          kind: "handoff",
          audience: ownership.audience,
          assignedTo: ownership.assignedTo || (!ownership.audience ? targetFor : undefined),
          assignedToId: ownership.assignedToId,
          caller: ownership.caller,
          callerId: ownership.callerId,
          watchList: ownership.watchList,
          status: "open",
          ...(await actorFrom(args, ctx, store)),
        });

        const dest = note.assignedTo ? `@${note.assignedTo.handle}` : note.audience;
        return {
          text: `Handoff created for ${dest} in ${note.project}.\nid: ${note.id}\ntitle: ${note.title}`,
          target: note.id,
        };
      },
    },

    // 3. claim
    {
      name: "claim",
      description: "Claim an open handoff or task by title or id so another agent does not take it. If actor is omitted, the key's bound Directory member is the claimer. An unbound key must pass actor, actor_id, or actor_handle. Claim by id requires expected_version. Claim by title may omit expected_version; the atomic claim still decides the winner. A missing expected_version on claim by id returns JSON-RPC -32602 Version required. A stale expected_version returns JSON-RPC -32009.",
      inputSchema: schema({
        name: str,
        project: str,
        actor: str,
        actor_id: str,
        actor_handle: str,
        assigned_to: str,
        expected_version: { type: "integer", description: "Required when claiming by record id. Optional when claiming by title." },
      }, ["name"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = optional(args, "name", 200) || need(args, "id", 120);
        const project = optional(args, "project", 80);
        const byId = await store.getNoteById(name);
        const found = byId && !byId.trashedAt
          ? await resolveNoteByNameOrId(store, byId.id, project, ctx)
          : await resolveNoteByNameOrId(store, name, project, ctx);
        const actor = await resolveClaimActor(args, ctx, store);
        const expectedVersion = await requireNoteVersion(store, found, args, !(byId && !byId.trashedAt));
        const updated = await store.claimNote(found.id, {
          expectedVersion,
          claimedBy: actor.actor,
          assignedTo: optional(args, "assigned_to", 80) || actor.actor,
          ...actor,
        });
        return {
          text: `Claimed "${updated.title}" (id: ${updated.id}, version: ${updated.version}) as ${actor.actor}.`,
          target: updated.id,
        };
      },
    },

    // 4. complete
    {
      name: "complete",
      description: "Mark a handoff or task as done, optionally appending a short completion note. Requires expected_version. A missing expected_version returns JSON-RPC -32602 Version required. A stale expected_version returns JSON-RPC -32009.",
      inputSchema: schema({ name: str, note: str, project: str, actor: str, actor_id: str, expected_version: { type: "integer" } }, ["name"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = optional(args, "name", 200) || need(args, "id", 120);
        const project = optional(args, "project", 80);
        const completionNote = optional(args, "note", 10_000);
        const found = await resolveNoteByNameOrId(store, name, project, ctx);
        const expectedVersion = await requireNoteVersion(store, found, args);
        const actor = await actorFrom(args, ctx, store);
        const actorName = actor.actor || callerLabel(ctx);

        const body = completionNote
          ? `${found.body.trimEnd()}\n\n---\nCompleted by ${actorName}: ${completionNote}`
          : found.body;

        const updated = await store.updateNote(found.id, {
          expectedVersion,
          status: "done",
          body,
          comment: completionNote || undefined,
          ...actor,
        });
        return {
          text: `Completed "${updated.title}" (id: ${updated.id}).`,
          target: updated.id,
        };
      },
    },

    // 5. briefing
    {
      name: "briefing",
      description: "Return a concise summary of recent activity, open handoffs, and open checklist tasks.",
      inputSchema: schema({}),
      async handler(_args, ctx): Promise<McpToolResult> {
        let notes = await store.listAllNotes(false);
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          notes = notes.filter((note) => noteVisible(note, scope, projects));
        }
        const openHandoffs = notes.filter((n) => n.kind !== "note" && waitingOn(n));
        const tasks = openChecklistLines(notes);
        const recent = notes.slice(0, 5);

        const parts: string[] = [
          `Board summary: ${notes.length} active notes, ${openHandoffs.length} open handoffs/tasks, ${tasks.length} open checklist items.`,
        ];
        if (openHandoffs.length > 0) {
          parts.push(
            `Open handoffs: ${openHandoffs
              .slice(0, 5)
              .map((n) => `"${titleOf(n)}" (for ${n.audience || "unassigned"}, ${n.status || "open"})`)
              .join("; ")}.`,
          );
        }
        if (recent.length > 0) {
          parts.push(`Recently updated: ${recent.map((n) => `"${titleOf(n)}"`).join(", ")}.`);
        }
        return { text: parts.join(" ") };
      },
    },

    // 6. capture
    {
      name: "capture",
      description:
        "Quickly capture a note or handoff. Put the content in text. Set 'for' when saving a handoff.",
      inputSchema: schema(
        {
          text: str,
          title: str,
          project: str,
          folder: str,
          source: str,
          for: { ...str, description: "Optional assignment group or Directory member. Handoffs need assigned_to or for." },
          assigned_to: str,
          caller: str,
          watch_list: { type: "array", items: str },
          actor: str,
          actor_id: str,
        },
        ["text"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const text = need(args, "text", 90_000);
        const firstLine = text.split("\n")[0]?.replace(/^#+\s*/, "").trim().slice(0, 80) || "Quick Note";
        const title = optional(args, "title", 200) || firstLine;
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80) || "Notes";
        const source = optional(args, "source", 80) || callerLabel(ctx);
        const ownership = ownershipFrom(args);
        const isHandoff = folder.toLowerCase() === "handoff";

        const note = await store.createNote({
          title,
          body: text,
          project,
          folder,
          source,
          scopeGuard: await scopeGuardFor(store, ctx),
          audience: ownership.audience,
          assignedTo: ownership.assignedTo,
          assignedToId: ownership.assignedToId,
          caller: ownership.caller,
          callerId: ownership.callerId,
          watchList: ownership.watchList,
          kind: isHandoff ? "handoff" : "note",
          tags: isHandoff ? ["handoff"] : [],
          status: isHandoff ? "open" : "",
          ...(await actorFrom(args, ctx, store)),
        });
        return {
          text: `Captured "${note.title}" in ${note.project} (id: ${note.id}).`,
          target: note.id,
        };
      },
    },

    // 7. add_to_named_note
    {
      name: "add_to_named_note",
      description: "Append text to an existing note matched by title, or create it if the name has no match. When the name matches a record hidden from the key's scope, this returns Not found and does not create a second record. That reveals a hidden title exists. Title matching is limited to records inside the caller's key scope. Appending requires expected_version.",
      inputSchema: schema({ name: str, text: str, project: str, folder: str, expected_version: { type: "integer" } }, ["name", "text"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = need(args, "name", 200);
        const text = need(args, "text", 50_000);
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80) || "Notes";

        const match = await findScopedNoteByName(store, name, ctx, project || undefined);
        if (match) {
          const expectedVersion = await requireNoteVersion(store, match, args);
          const updated = await store.appendToNote(match.id, text, { ...await actorFrom(args, ctx, store), expectedVersion });
          return {
            text: `Appended to "${updated.title}" (id: ${updated.id}).`,
            target: updated.id,
          };
        }
        if (await hiddenTitleMatch(store, name, ctx)) {
          throw new ScopeError(NOT_FOUND, 404, -32004);
        }

        const created = await store.createNote({
          title: name,
          body: text,
          project: optional(args, "project", 80) || project,
          folder,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          source: callerLabel(ctx),
          scopeGuard: await scopeGuardFor(store, ctx),
          ...await actorFrom(args, ctx, store),
        });
        return {
          text: `Created "${created.title}" in ${created.project} (id: ${created.id}).`,
          target: created.id,
        };
      },
    },

    // 8. recall
    {
      name: "recall",
      description: "Search notes and return short relevant excerpts matching a topic or query.",
      inputSchema: schema({ query: str }, ["query"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const query = need(args, "query", 200).toLowerCase();
        const terms = query.split(/\s+/).filter((t) => t.length > 1);
        let notes = await store.listAllNotes(false);
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          notes = notes.filter((note) => noteVisible(note, scope, projects));
        }

        const scored = notes
          .map((note) => {
            const hay = `${note.title} ${note.project} ${note.tags.join(" ")} ${note.body}`.toLowerCase();
            let score = titleScore(note.title, query);
            for (const term of terms) {
              if (hay.includes(term)) score += 15;
            }
            return { note, score };
          })
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5);

        if (scored.length === 0) {
          return { text: `Nothing found for "${query}".` };
        }
        return {
          text: scored
            .map(({ note }) => `- ${titleOf(note)} [${note.project}]: ${snippet(note.body)}`)
            .join("\n"),
        };
      },
    },

    // 9. open_tasks
    {
      name: "open_tasks",
      description: "List open handoffs/tasks and unchecked markdown checklist items across active notes.",
      inputSchema: schema({}),
      async handler(_args, ctx): Promise<McpToolResult> {
        let notes = await store.listAllNotes(false);
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          notes = notes.filter((note) => noteVisible(note, scope, projects));
        }
        const openCards = notes.filter((n) => n.kind !== "note" && waitingOn(n));
        const checklist = openChecklistLines(notes);

        const sections: string[] = [];
        if (openCards.length > 0) {
          sections.push(
            `Open cards (${openCards.length}):\n${openCards
              .map((n) => `- [${n.status || "open"}] ${titleOf(n)} (for: ${n.audience || "unassigned"}, id: ${n.id})`)
              .join("\n")}`,
          );
        }
        if (checklist.length > 0) {
          sections.push(`Open checklist items (${checklist.length}):\n${checklist.map((l) => `- ${l}`).join("\n")}`);
        }
        if (sections.length === 0) {
          return { text: "No open tasks or checklist items." };
        }
        return { text: sections.join("\n\n") };
      },
    },

    // 10. read_note
    {
      name: "read_note",
      description: "Read a note by title or id. Title matching uses only records inside the caller's key scope. A hidden match is reported as not found.",
      inputSchema: schema({ name: str }, ["name"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = need(args, "name", 200);
        const note = await resolveNoteByNameOrId(store, name, undefined, ctx);
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        assertNoteVisible(note, scope, projects);
        const all = await store.listAllNotes(true);
        const visibleIds = visibleNoteIds(all, scope, projects);
        return { text: formatFullNote(redactNoteGraph(note, visibleIds, all)), target: note.id };
      },
    },

    // 11. list_notes
    {
      name: "list_notes",
      description:
        "List notes newest first. Skips trash unless include_trashed is true. Pass 'for' to list only open handoffs/tasks assigned to that group. Each note includes spaceId and spaceSlug.",
      inputSchema: schema({
        project: str,
        folder: str,
        for: str,
        assigned_to: str,
        caller: str,
        include_trashed: { type: "boolean" },
        cursor: { ...str, description: "Opaque cursor from a previous nextCursor. Includes the Space." },
        limit: { type: "number", description: "Page size. Defaults to 50 when cursor or limit is set. Caps at 100." },
      }),
      async handler(args, ctx): Promise<McpToolResult> {
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80).toLowerCase();
        const targetFor = optional(args, "assigned_to", 80) || optional(args, "for", 80);
        const caller = optional(args, "caller", 80);
        const includeTrashed = Boolean(args.include_trashed);
        const cursor = optional(args, "cursor", 400) || undefined;
        const limit = typeof args.limit === "number" ? args.limit : undefined;
        const paginate = Boolean(cursor || limit);

        const page = paginate ? await store.listNotesPage({ includeTrashed, cursor, limit: limit ?? 50 }) : null;
        let notes = page ? page.notes : await store.listAllNotes(includeTrashed);
        const nextCursor = page?.nextCursor ?? null;
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          notes = notes.filter((note) => noteVisible(note, scope, projects));
        }
        if (project) {
          const pSlug = slugify(project);
          notes = notes.filter((n) => slugify(n.project) === pSlug);
        }
        if (folder) {
          notes = notes.filter((n) => n.folder.toLowerCase() === folder);
        }
        if (targetFor) {
          notes = notes.filter((n) => matchesAssignee(n, targetFor) && !alreadyShipped(n));
        }
        if (caller) {
          notes = notes.filter((n) =>
            (n.caller && (namesPerson(n.caller.name, caller) || namesPerson(n.caller.handle, caller))) ||
            namesPerson(n.source, caller),
          );
        }

        if (notes.length === 0) {
          return { text: nextCursor ? `No matching notes found.\nnextCursor: ${nextCursor}` : "No matching notes found." };
        }
        return { text: `${notes.map(lineFor).join("\n\n")}${nextCursor ? `\n\nnextCursor: ${nextCursor}` : ""}` };
      },
    },

    // 12. list_projects
    {
      name: "list_projects",
      description: "List registered projects and project names currently in use on the board, including each project's version.",
      inputSchema: schema({
        include_archived: { type: "boolean" },
      }),
      async handler(args, ctx): Promise<McpToolResult> {
        const includeArchived = Boolean(args.include_archived);
        const [allProjects, notes] = await Promise.all([
          store.listProjects(includeArchived),
          store.listAllNotes(false),
        ]);
        const scope = scopeFromIdentity(ctx.identity);
        const projects = scope?.projectIds.length
          ? allProjects.filter((project) => scope.projectIds.includes(project.id))
          : scope?.restrictionMode === "deny_all"
            ? []
            : allProjects;
        const visibleNotes = scope ? notes.filter((note) => noteVisible(note, scope, allProjects)) : notes;

        const counts = new Map<string, number>();
        for (const note of visibleNotes) {
          const key = slugify(note.project || "unsorted");
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }

        if (projects.length === 0 && counts.size === 0) {
          return { text: "No projects yet." };
        }

        const lines = projects.map((p) => {
          const count = counts.get(p.slug) ?? 0;
          const archived = p.archivedAt ? " [archived]" : "";
          const desc = p.description ? ` — ${p.description}` : "";
          return `- ${p.name} (slug: ${p.slug}, notes: ${count}, version: ${p.version})${archived}${desc}`;
        });
        return { text: lines.join("\n") || "No active projects." };
      },
    },

    // 13. get_note
    {
      name: "get_note",
      description: "Read one note by id, including metadata, tags, spaceId, and spaceSlug.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const note = await store.getNoteById(id);
        const projects = await store.listProjects(true);
        const visible = assertNoteVisible(note, scopeFromIdentity(ctx.identity), projects);
        const all = await store.listAllNotes(true);
        const visibleIds = visibleNoteIds(all, scopeFromIdentity(ctx.identity), projects);
        return { text: formatFullNote(redactNoteGraph(visible, visibleIds, all)), target: visible.id };
      },
    },

    // 14. search_notes
    {
      name: "search_notes",
      description: "Search titles, bodies, projects, and tags across non-trashed notes.",
      inputSchema: schema({ query: str }, ["query"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const query = need(args, "query", 200).toLowerCase();
        let notes = await store.listAllNotes(false);
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          notes = notes.filter((note) => noteVisible(note, scope, projects));
        }
        const hits = notes.filter((n) => {
          const hay = `${n.title} ${n.body} ${n.project} ${n.folder} ${n.audience} ${n.claimedBy} ${n.caller?.name ?? ""} ${n.assignedTo?.name ?? ""} ${n.tags.join(" ")}`.toLowerCase();
          return hay.includes(query);
        });
        if (hits.length === 0) return { text: `No notes matched "${query}".` };
        return { text: hits.map(lineFor).join("\n\n") };
      },
    },

    // 15. create_note
    {
      name: "create_note",
      description:
        "Create a note. Project defaults to Inbox when omitted. Set assigned_to (Directory member) and optional caller/watch_list. Assignment group ('for') is optional, including for handoffs. A bound key may not pass actor, actor_id, or actor_handle for another member.",
      inputSchema: schema(
        {
          title: str,
          body: str,
          project: str,
          folder: str,
          tags: { type: "array", items: str },
          for: { ...str, description: "Optional assignment group, or a Directory member handle/name." },
          assigned_to: str,
          assigned_to_id: str,
          caller: str,
          caller_id: str,
          watch_list: { type: "array", items: str },
          actor: str,
          actor_id: str,
          priority: { ...str, description: "Optional priority: low, normal, high, or critical." },
          parent_id: { ...str, description: "Optional parent record id for a subtask." },
          due_at: { ...str, description: "Optional ISO-8601 due timestamp." },
          sla_at: { ...str, description: "Optional ISO-8601 SLA timestamp." },
          blocked_by: { type: "array", items: str, description: "Record ids that block this record." },
          related_to: { type: "array", items: str, description: "Related record ids." },
        },
        ["title"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const title = need(args, "title", 200);
        const body = optional(args, "body", 100_000);
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80) || "Notes";
        const tags = normalizeTags(args.tags ?? []);
        const ownership = ownershipFrom(args);
        const priority = optional(args, "priority", 20);
        const parentId = optional(args, "parent_id", 120);
        const dueAt = optional(args, "due_at", 40);
        const slaAt = optional(args, "sla_at", 40);

        await assertReferencedNotesVisible(store, ctx, [
          parentId,
          ...(Array.isArray(args.blocked_by) ? args.blocked_by.map(String) : []),
          ...(Array.isArray(args.related_to) ? args.related_to.map(String) : []),
        ]);
        const note = await store.createNote({
          title,
          body,
          project,
          folder,
          tags,
          audience: ownership.audience,
          scopeGuard: await scopeGuardFor(store, ctx),
          assignedTo: ownership.assignedTo,
          assignedToId: ownership.assignedToId,
          caller: ownership.caller,
          callerId: ownership.callerId,
          watchList: ownership.watchList,
          source: callerLabel(ctx),
          ...(priority ? { priority } : {}),
          ...(parentId ? { parentId } : {}),
          ...(dueAt ? { dueAt } : {}),
          ...(slaAt ? { slaAt } : {}),
          ...(Array.isArray(args.blocked_by) ? { blockedBy: args.blocked_by.map(String) } : {}),
          ...(Array.isArray(args.related_to) ? { relatedTo: args.related_to.map(String) } : {}),
          ...(await actorFrom(args, ctx, store)),
        });
        return {
          text: `Created note "${note.title}"\nid: ${note.id}\nproject: ${note.project}${note.assignedTo ? `\nassigned_to: @${note.assignedTo.handle}` : ""}${note.audience ? `\nfor: ${note.audience}` : ""}`,
          target: note.id,
        };
      },
    },

    // 16. update_note
    {
      name: "update_note",
      description: "Update a note, including caller, assigned_to, watch_list, optional assignment group, and status. Requires expected_version. A bound key acts only as its own member. Passing actor, actor_id, or actor_handle for another member returns actor_override_forbidden. An unbound key should pass actor, actor_id, or actor_handle so self-actions do not webhook the actor. Status/comment changes notify Caller and Watch List. assigned_to_id \"\" clears Assigned To and claimed_by. Replacing blocked_by or related_to bumps the other-end records. A missing expected_version returns JSON-RPC -32602 Version required. A stale expected_version returns JSON-RPC -32009.",
      inputSchema: schema(
        {
          id: str,
          title: str,
          body: str,
          project: str,
          folder: str,
          for: str,
          assigned_to: str,
          assigned_to_id: str,
          caller: str,
          caller_id: str,
          watch_list: { type: "array", items: str },
          status: str,
          comment: str,
          actor: str,
          actor_id: str,
          tags: { type: "array", items: str },
          priority: { ...str, description: "Optional priority: low, normal, high, or critical." },
          parent_id: { ...str, description: "Parent record id, or empty string to clear." },
          due_at: { ...str, description: "ISO-8601 due timestamp, or empty string to clear." },
          sla_at: { ...str, description: "ISO-8601 SLA timestamp, or empty string to clear." },
          blocked_by: { type: "array", items: str, description: "Replace blocked_by links with these record ids." },
          related_to: { type: "array", items: str, description: "Replace related_to links with these record ids." },
          expected_version: { type: "integer", description: "Current record version from get_note or read_note." },
        },
        ["id"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        await assertBoundKeyActor(args, ctx, store);
        const id = need(args, "id", 120);
        const existing = await requireVisibleNote(store, id, ctx);
        const ownership = ownershipFrom(args);
        for (const ref of [ownership.assignedTo, ownership.assignedToId, ownership.caller, ownership.callerId, ...(ownership.watchList ?? [])]) {
          if (ref && !(await store.findMember(ref))) throw new Error(`Directory member not found: ${ref}`);
        }
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        await assertReferencedNotesVisible(store, ctx, [
          typeof args.parent_id === "string" ? args.parent_id : undefined,
          ...(Array.isArray(args.blocked_by) ? args.blocked_by.map(String) : []),
          ...(Array.isArray(args.related_to) ? args.related_to.map(String) : []),
        ]);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const updated = await store.updateNote(id, {
          expectedVersion,
          scopeGuard: scope
            ? (next) => assertMoveAllowed(scope, next, projects)
            : undefined,
          ...(args.title !== undefined ? { title: cut(args.title, 200) } : {}),
          ...(args.body !== undefined ? { body: String(args.body ?? "") } : {}),
          ...(args.project !== undefined ? { project: cut(args.project, 80) } : {}),
          ...(args.folder !== undefined ? { folder: cut(args.folder, 80) } : {}),
          ...(args.for !== undefined ? { audience: cut(args.for, 80) } : {}),
          ...(args.assigned_to !== undefined ? { assignedTo: cut(args.assigned_to, 80) } : {}),
          ...(args.assigned_to_id !== undefined ? { assignedToId: cut(args.assigned_to_id, 120) } : {}),
          ...(args.caller !== undefined ? { caller: cut(args.caller, 80) } : {}),
          ...(args.caller_id !== undefined ? { callerId: cut(args.caller_id, 120) } : {}),
          ...(args.watch_list !== undefined ? { watchList: ownership.watchList } : {}),
          ...(args.status !== undefined ? { status: cut(args.status, 20) } : {}),
          ...(args.comment !== undefined ? { comment: String(args.comment ?? "") } : {}),
          ...(args.tags !== undefined ? { tags: normalizeTags(args.tags) } : {}),
          ...(args.priority !== undefined ? { priority: cut(args.priority, 20) } : {}),
          ...(args.parent_id !== undefined ? { parentId: cut(args.parent_id, 120) } : {}),
          ...(args.due_at !== undefined ? { dueAt: cut(args.due_at, 40) } : {}),
          ...(args.sla_at !== undefined ? { slaAt: cut(args.sla_at, 40) } : {}),
          ...(args.blocked_by !== undefined ? { blockedBy: Array.isArray(args.blocked_by) ? args.blocked_by.map(String) : [] } : {}),
          ...(args.related_to !== undefined ? { relatedTo: Array.isArray(args.related_to) ? args.related_to.map(String) : [] } : {}),
          ...(await actorFrom(args, ctx, store)),
        });
        return {
          text: `Updated "${updated.title}" (id: ${updated.id}).`,
          target: updated.id,
        };
      },
    },

    // 17. append_to_note
    {
      name: "append_to_note",
      description: "Append text to a note body by id. Requires expected_version.",
      inputSchema: schema({ id: str, text: str, expected_version: { type: "integer" } }, ["id", "text"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const text = need(args, "text", 50_000);
        const existing = await requireVisibleNote(store, id, ctx);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const updated = await store.appendToNote(id, text, { ...await actorFrom(args, ctx, store), expectedVersion });
        return {
          text: `Appended to "${updated.title}" (id: ${updated.id}).`,
          target: updated.id,
        };
      },
    },

    // 18. set_project
    {
      name: "set_project",
      description: "Move a note into a project. Requires expected_version.",
      inputSchema: schema({ id: str, project: str, expected_version: { type: "integer" } }, ["id", "project"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const project = need(args, "project", 80);
        const existing = await requireVisibleNote(store, id, ctx);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        const updated = await store.updateNote(id, {
          project,
          expectedVersion,
          scopeGuard: scope ? (next) => assertMoveAllowed(scope, next, projects) : undefined,
        });
        return {
          text: `Moved "${updated.title}" to project ${updated.project}.`,
          target: updated.id,
        };
      },
    },

    // 19. set_tags
    {
      name: "set_tags",
      description: "Replace a note's tags. Requires expected_version.",
      inputSchema: schema({ id: str, tags: { type: "array", items: str }, expected_version: { type: "integer" } }, ["id", "tags"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const tags = normalizeTags(args.tags ?? []);
        const existing = await requireVisibleNote(store, id, ctx);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        const updated = await store.updateNote(id, {
          tags,
          expectedVersion,
          scopeGuard: scope ? (next) => assertMoveAllowed(scope, next, projects) : undefined,
        });
        return {
          text: `Updated tags on "${updated.title}": ${updated.tags.join(", ") || "(none)"}.`,
          target: updated.id,
        };
      },
    },

    // 20. open_daily_note
    {
      name: "open_daily_note",
      description: "Open or create the daily note for a YYYY-MM-DD date (defaults to today).",
      inputSchema: schema({ day: str }),
      async handler(args, ctx): Promise<McpToolResult> {
        const day = optional(args, "day", 20);
        const { note, created } = await store.openDailyNote(day || undefined, callerLabel(ctx));
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        const visible = assertNoteVisible(note, scope, projects);
        const all = await store.listAllNotes(true);
        return {
          text: `${created ? "Created" : "Opened"} daily note for ${visible.dailyOn}:\n\n${formatFullNote(redactNoteGraph(visible, visibleNoteIds(all, scope, projects), all))}`,
          target: visible.id,
        };
      },
    },

    // 21. delete_note
    {
      name: "delete_note",
      description: "Move a note to trash (soft delete). Requires expected_version. A bound key may not pass actor, actor_id, or actor_handle for another member.",
      inputSchema: schema({ id: str, actor: str, actor_id: str, expected_version: { type: "integer" } }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const existing = await requireVisibleNote(store, id, ctx);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const trashed = await store.trashNote(id, { ...await actorFrom(args, ctx, store), expectedVersion });
        return {
          text: `Moved "${trashed.title}" (id: ${trashed.id}) to trash.`,
          target: trashed.id,
        };
      },
    },

    // 22. restore_note
    {
      name: "restore_note",
      description: "Restore a trashed note. Requires expected_version.",
      inputSchema: schema({ id: str, actor: str, actor_id: str, expected_version: { type: "integer" } }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const existing = await requireVisibleNote(store, id, ctx);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const restored = await store.restoreNote(id, { ...await actorFrom(args, ctx, store), expectedVersion });
        return {
          text: `Restored "${restored.title}" (id: ${restored.id}).`,
          target: restored.id,
        };
      },
    },

    // 23. export_board
    {
      name: "export_board",
      description: "Export the entire notes board (including trash) as JSON.",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const payload = await store.exportBoard();
        return { text: JSON.stringify(payload, null, 2) };
      },
    },

    // 24. import_board
    {
      name: "import_board",
      description:
        "Import notes from a board export array. Matches by id. Same id and higher incoming version updates the row. Same id and lower incoming version keeps the existing row. Same id, same version, and different content is a conflict and keeps the existing row. Import suppresses per-record webhooks and emits one import.completed event after commit.",
      inputSchema: schema({ notes: { type: "array", items: { type: "object" } } }, ["notes"]),
      async handler(args): Promise<McpToolResult> {
        try {
          const list = Array.isArray(args.notes) ? (args.notes as Record<string, unknown>[]) : [];
          const result = await store.importBoard(list);
          return {
            text: `Import complete: ${result.imported} imported, ${result.updated} updated, ${result.skipped} skipped, ${result.conflicts.length} conflicts.`,
          };
        } catch (err) {
          if (err instanceof ImportValidationError && err.code === "import_member_not_found") {
            return {
              text: "Not found.",
              isError: true,
              rpcError: { code: -32004, message: "Not found.", data: { code: "not_found" } },
            };
          }
          if (err instanceof ImportValidationError && err.code !== "import_failed") {
            return {
              text: err.message,
              isError: true,
              rpcError: { code: -32602, message: err.message, data: { code: err.code } },
            };
          }
          console.error("[open-mcp] Import failed:", err);
          return {
            text: "import_failed",
            isError: true,
            rpcError: { code: -32000, message: "import_failed", data: { code: "import_failed" } },
          };
        }
      },
    },

    // ---- Board Management Tools (7) ----

    // 25. reopen_note
    {
      name: "reopen_note",
      description: "Reopen a completed or claimed handoff/task back to open status and clear claimed_by. Requires expected_version.",
      inputSchema: schema({ id: str, for: str, assigned_to: str, actor: str, actor_id: str, expected_version: { type: "integer" } }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const existing = await requireVisibleNote(store, id, ctx);
        const expectedVersion = await requireNoteVersion(store, existing, args);
        const nextFor = optional(args, "for", 80);
        const assignedTo = optional(args, "assigned_to", 80);
        const updated = await store.updateNote(id, {
          expectedVersion,
          status: "open",
          claimedBy: "",
          ...(nextFor ? { audience: nextFor } : {}),
          ...(assignedTo ? { assignedTo } : {}),
          ...(await actorFrom(args, ctx, store)),
        });
        return {
          text: `Reopened "${updated.title}" (id: ${updated.id}, status: open${updated.audience ? `, for: ${updated.audience}` : ""}).`,
          target: updated.id,
        };
      },
    },

    // 26. list_groups
    {
      name: "list_groups",
      description: "List all registered assignment groups (queues/teams/agents), including each group's version.",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const groups = await store.listGroups();
        if (groups.length === 0) {
          return { text: "No assignment groups registered yet." };
        }
        const lines = groups.map((g) => {
          const hook = g.webhookUrl ? ` | webhook: ${g.webhookUrl}` : "";
          const roster = g.members.length ? ` | members: ${g.members.map((m) => `@${m.handle}`).join(", ")}` : "";
          const desc = g.description ? ` — ${g.description}` : "";
          return `- ${g.name} (id: ${g.id}, slug: ${g.slug}, version: ${g.version}${hook}${roster})${desc}`;
        });
        return { text: lines.join("\n") };
      },
    },

    // 27. create_group
    {
      name: "create_group",
      description:
        "Create a first-class assignment group (queue/team/agent) with optional description and per-group webhook.",
      inputSchema: schema(
        {
          name: str,
          description: str,
          webhook_url: str,
          webhook_bearer: str,
          webhook_signing_secret: { ...str, description: "Optional HMAC signing secret. Stored encrypted; never echoed back." },
          generate_signing_secret: { type: "boolean", description: "Generate a signing secret and return it once." },
          webhook_labels: { type: "array", items: str, description: "Record labels this group webhook should receive. Prefix with - to exclude a label from an otherwise matching subscription, e.g. -watchdog." },
        },
        ["name"],
      ),
      async handler(args): Promise<McpToolResult> {
        store.lastGeneratedSigningSecret = "";
        const group = await store.createGroup({
          name: need(args, "name", 80),
          description: optional(args, "description", 400),
          webhookUrl: optional(args, "webhook_url", 500),
          webhookBearer: optional(args, "webhook_bearer", 500),
          webhookSigningSecret: optional(args, "webhook_signing_secret", 500) || undefined,
          generateSigningSecret: args.generate_signing_secret === true,
          webhookLabels: args.webhook_labels !== undefined ? parseLabelFilters(args.webhook_labels, { strict: true }).entries : undefined,
        });
        const shown = store.lastGeneratedSigningSecret
          ? ` signing_secret (shown once): ${store.lastGeneratedSigningSecret}`
          : "";
        store.lastGeneratedSigningSecret = "";
        return {
          text: `Created assignment group "${group.name}" (id: ${group.id}, slug: ${group.slug}).${shown}`,
          target: group.id,
        };
      },
    },

    // 28. update_group
    {
      name: "update_group",
      description: "Update an existing assignment group's name, description, or webhook settings. Requires expected_version. A cleared signing secret stays cleared on later edits. Setting a URL on a group that had none turns the webhook on unless webhook_enabled is false.",
      inputSchema: schema(
        {
          id: { ...str, description: "Group id, name, or slug." },
          name: str,
          description: str,
          webhook_url: str,
          webhook_bearer: str,
          webhook_signing_secret: str,
          generate_signing_secret: { type: "boolean" },
          webhook_enabled: { type: "boolean", description: "Turn the group webhook on or off. Setting a URL on a group that had none turns it on unless this is false." },
          webhook_labels: { type: "array", items: str },
          expected_version: { type: "integer" },
        },
        ["id"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const expectedVersion = await requireEntityVersion(await store.getGroup(id), args, `Assignment group not found: ${id}`);
        store.lastGeneratedSigningSecret = "";
        const updated = await store.updateGroup(id, {
          expectedVersion,
          ...(args.name !== undefined ? { name: cut(args.name, 80) } : {}),
          ...(args.description !== undefined ? { description: cut(args.description, 400) } : {}),
          ...(args.webhook_url !== undefined ? { webhookUrl: cut(args.webhook_url, 500) } : {}),
          ...(args.webhook_bearer !== undefined ? { webhookBearer: cut(args.webhook_bearer, 500) } : {}),
          ...(args.webhook_signing_secret !== undefined ? { webhookSigningSecret: cut(args.webhook_signing_secret, 500) } : {}),
          ...(args.generate_signing_secret === true ? { generateSigningSecret: true } : {}),
          ...(args.webhook_enabled !== undefined ? { webhookEnabled: args.webhook_enabled === true } : {}),
          ...(args.webhook_labels !== undefined ? { webhookLabels: parseLabelFilters(args.webhook_labels, { strict: true }).entries } : {}),
        });
        return {
          text: `Updated assignment group "${updated.name}" (id: ${updated.id}, slug: ${updated.slug}).`,
          target: updated.id,
        };
      },
    },

    // 29. delete_group
    {
      name: "delete_group",
      description: "Delete an assignment group by id, name, or slug. Requires expected_version.",
      inputSchema: schema({ id: { ...str, description: "Group id, name, or slug." }, expected_version: { type: "integer" } }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const expectedVersion = await requireEntityVersion(await store.getGroup(id), args, `Assignment group not found: ${id}`);
        const deleted = await store.deleteGroup(id, expectedVersion);
        if (!deleted) throw new Error(`Assignment group not found: ${id}`);
        return {
          text: `Deleted assignment group "${deleted.name}" (id: ${deleted.id}).`,
          target: deleted.id,
        };
      },
    },

    // 30. create_project
    {
      name: "create_project",
      description: "Create (or unarchive) a first-class project on the board.",
      inputSchema: schema({ name: str, description: str }, ["name"]),
      async handler(args): Promise<McpToolResult> {
        const project = await store.createProject({
          name: need(args, "name", 80),
          description: optional(args, "description", 400),
        });
        return {
          text: `Project "${project.name}" ready (id: ${project.id}, slug: ${project.slug}).`,
          target: project.id,
        };
      },
    },

    // 31. archive_project
    {
      name: "archive_project",
      description: "Archive a project by id, name, or slug (notes remain intact). Requires expected_version.",
      inputSchema: schema({ id: { ...str, description: "Project id, name, or slug." }, expected_version: { type: "integer" } }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const projects = await store.listProjects(true);
        const needle = id.toLowerCase();
        const current = projects.find((project) => project.id === id || project.slug === needle || project.name.toLowerCase() === needle) ?? null;
        const expectedVersion = await requireEntityVersion(current, args, `Active project not found: ${id}`);
        const archived = await store.archiveProject(id, expectedVersion);
        if (!archived) throw new Error(`Active project not found: ${id}`);
        return {
          text: `Archived project "${archived.name}" (id: ${archived.id}).`,
          target: archived.id,
        };
      },
    },

    // 32. list_directory
    {
      name: "list_directory",
      description:
        "List Directory users and bots with handle, role, webhook status, label subscriptions, and version. Secrets are never returned; has_webhook_secret and has_webhook_signing_secret indicate stored credentials.",
      inputSchema: schema({
        kind: { ...str, description: "Optional filter: user or bot." },
      }),
      async handler(args): Promise<McpToolResult> {
        const kind = optional(args, "kind", 12).toLowerCase();
        let members = await store.listMembers();
        if (kind === "user" || kind === "bot") members = members.filter((m) => m.kind === kind);
        if (members.length === 0) return { text: "Directory is empty. Onboard a user or bot with create_directory_member." };
        return {
          text: members
            .map((m) => {
              const hook = m.webhookUrl ? `webhook: ${m.webhookUrl}` : "webhook: none";
              const secret = m.hasWebhookSecret ? "secret: set" : "secret: none";
              const signing = m.hasWebhookSigningSecret ? "signing: set" : "signing: none";
              const labels = m.webhookLabels.length ? ` | labels: ${m.webhookLabels.join(",")}` : "";
              const grandfathered = m.lanHttpGrandfathered ? " | lan_http_grandfathered: true" : "";
              const role = m.role ? ` | ${m.role}` : "";
              return `- ${m.name} (@${m.handle}) [${m.kind}]${role} | ${hook} | ${secret} | ${signing}${labels}${grandfathered} | version: ${m.version} | id: ${m.id}`;
            })
            .join("\n"),
        };
      },
    },

    // 33. create_directory_member
    {
      name: "create_directory_member",
      description:
        "Onboard a Directory user or bot in one step: name, handle, kind, role, webhook URL, Bearer secret, HMAC signing secret, label subscriptions, and event preferences. A new webhook URL generates an HMAC secret by default and returns it once. Signed payloads include space_id, slug, and record_url. Creating a new handle needs no version. Upserting an existing handle requires expected_version. Secrets are encrypted at rest and never returned except a generated signing secret shown once.",
      inputSchema: schema(
        {
          name: str,
          handle: { ...str, description: "Unique slug. Auto-derived from name when omitted." },
          kind: { ...str, description: "user or bot. Defaults to user." },
          role: str,
          webhook_url: str,
          webhook_secret: { ...str, description: "Optional Bearer secret. Stored encrypted; never echoed back." },
          webhook_signing_secret: { ...str, description: "Optional HMAC-SHA256 signing secret. Stored encrypted; never echoed back." },
          generate_signing_secret: { type: "boolean", description: "Generate a signing secret and return it once in the tool result." },
          webhook_labels: { type: "array", items: str, description: "Record labels this member should receive, e.g. for:local-agent. Prefix with - to exclude a label, e.g. -watchdog. Excludes win over includes." },
          webhook_events: { type: "array", items: str },
          upsert: { type: "boolean" },
          expected_version: { type: "integer", description: "Required when upserting an existing Directory member." },
        },
        ["name"],
      ),
      async handler(args): Promise<McpToolResult> {
        store.lastGeneratedSigningSecret = "";
        const name = need(args, "name", 80);
        const handle = optional(args, "handle", 64) || undefined;
        const upsert = args.upsert !== false;
        let expectedVersion: number | undefined;
        if (upsert) {
          const existing = await store.findMember(handle || name);
          if (existing) expectedVersion = await requireEntityVersion(existing, args, `Directory member not found: ${handle || name}`);
        }
        const member = await store.createMember({
          name,
          handle,
          kind: optional(args, "kind", 12) || "user",
          role: optional(args, "role", 80),
          webhookUrl: optional(args, "webhook_url", 500) || undefined,
          webhookSecret: optional(args, "webhook_secret", 500) || undefined,
          webhookSigningSecret: optional(args, "webhook_signing_secret", 500) || undefined,
          generateSigningSecret: args.generate_signing_secret === true,
          webhookLabels: args.webhook_labels !== undefined ? parseLabelFilters(args.webhook_labels, { strict: true }).entries : undefined,
          webhookEvents: args.webhook_events !== undefined ? parseWebhookEvents(args.webhook_events) : undefined,
          upsert,
          expectedVersion,
        });
        const shown = store.lastGeneratedSigningSecret
          ? ` signing_secret (shown once): ${store.lastGeneratedSigningSecret}`
          : "";
        store.lastGeneratedSigningSecret = "";
        return {
          text: `Directory member ready: ${member.name} (@${member.handle}, ${member.kind}${member.role ? `, ${member.role}` : ""}). webhook: ${member.webhookUrl || "none"}; has_webhook_secret: ${member.hasWebhookSecret}; has_webhook_signing_secret: ${member.hasWebhookSigningSecret}.${shown}`,
          target: member.id,
        };
      },
    },

    // 34. update_directory_member
    {
      name: "update_directory_member",
      description: "Update a Directory member's name, handle, kind, role, webhook URL, Bearer secret, signing secret, webhook_enabled, label subscriptions, or event preferences. Requires expected_version. generate_signing_secret rotates the HMAC secret: for 24 hours Board sends X-Open-MCP-Signature for the new secret and X-Open-MCP-Signature-Previous for the old secret, both sha256=<hex>. A cleared signing secret stays cleared on later edits. Setting a URL on a member that had none turns the webhook on unless webhook_enabled is false. Disabling or clearing the webhook cancels queued deliveries. Secrets are never returned except a generated signing secret shown once.",
      inputSchema: schema(
        {
          id: { ...str, description: "Member id, handle, or name." },
          name: str,
          handle: str,
          kind: str,
          role: str,
          webhook_url: str,
          webhook_secret: str,
          webhook_signing_secret: str,
          generate_signing_secret: { type: "boolean" },
          webhook_enabled: { type: "boolean", description: "Turn the member webhook on or off. Setting a URL on a member that had none turns it on unless this is false." },
          webhook_labels: { type: "array", items: str },
          webhook_events: { type: "array", items: str },
          expected_version: { type: "integer" },
        },
        ["id"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const expectedVersion = await requireEntityVersion(await store.findMember(id), args, `Directory member not found: ${id}`);
        store.lastGeneratedSigningSecret = "";
        const updated = await store.updateMember(id, {
          expectedVersion,
          ...(args.name !== undefined ? { name: cut(args.name, 80) } : {}),
          ...(args.handle !== undefined ? { handle: cut(args.handle, 64) } : {}),
          ...(args.kind !== undefined ? { kind: cut(args.kind, 12) } : {}),
          ...(args.role !== undefined ? { role: cut(args.role, 80) } : {}),
          ...(args.webhook_url !== undefined ? { webhookUrl: cut(args.webhook_url, 500) } : {}),
          ...(args.webhook_secret !== undefined ? { webhookSecret: cut(args.webhook_secret, 500) } : {}),
          ...(args.webhook_signing_secret !== undefined ? { webhookSigningSecret: cut(args.webhook_signing_secret, 500) } : {}),
          ...(args.generate_signing_secret === true ? { generateSigningSecret: true } : {}),
          ...(args.webhook_enabled !== undefined ? { webhookEnabled: args.webhook_enabled === true } : {}),
          ...(args.webhook_labels !== undefined ? { webhookLabels: parseLabelFilters(args.webhook_labels, { strict: true }).entries } : {}),
          ...(args.webhook_events !== undefined ? { webhookEvents: parseWebhookEvents(args.webhook_events) } : {}),
        });
        const shown = store.lastGeneratedSigningSecret
          ? ` signing_secret (shown once): ${store.lastGeneratedSigningSecret}`
          : "";
        store.lastGeneratedSigningSecret = "";
        return {
          text: `Updated Directory member ${updated.name} (@${updated.handle}). has_webhook_secret: ${updated.hasWebhookSecret}; has_webhook_signing_secret: ${updated.hasWebhookSigningSecret}.${shown}`,
          target: updated.id,
        };
      },
    },

    // 35. preview_delete_directory_member
    {
      name: "preview_delete_directory_member",
      description:
        "Preview the side effects of removing a Directory user or bot: webhook URL, Bearer secret, HMAC signing secret, label subscriptions, bound API keys, pending deliveries, assigned records, caller references, Watch List entries, and Assignment Group roster rows. Does not delete anything.",
      inputSchema: schema(
        {
          id: { ...str, description: "Member id, handle, or name." },
          handle: { ...str, description: "Member handle if id is omitted." },
        },
      ),
      async handler(args): Promise<McpToolResult> {
        const key = optional(args, "id", 120) || optional(args, "handle", 80);
        if (!key) throw new Error("id or handle is required");
        const preview = await store.previewDeleteMember(key);
        if (!preview) throw new Error(`Directory member not found: ${cut(key, 120)}`);
        return {
          text: [
            `Delete preview for ${preview.member.name} (@${preview.member.handle}).`,
            `webhook_configured: ${preview.webhookConfigured}`,
            `has_webhook_secret: ${preview.hasWebhookSecret}`,
            `has_webhook_signing_secret: ${preview.hasWebhookSigningSecret}`,
            `webhook_labels: ${preview.webhookLabels.join(", ") || "(none)"}`,
            `bound_keys: ${preview.boundKeys}`,
            `pending_deliveries: ${preview.pendingDeliveries}`,
            `assigned_records: ${preview.assignedRecords}`,
            `caller_records: ${preview.callerRecords}`,
            `watch_list_records: ${preview.watchListRecords}`,
            `groups: ${preview.groups}`,
          ].join("\n"),
          target: preview.member.id,
        };
      },
    },

    // 36. delete_directory_member
    {
      name: "delete_directory_member",
      description:
        "Destructive: permanently remove a Directory user or bot by id, handle, or name. Requires expected_version. Deletes webhook URL, Bearer secret, HMAC signing secret, and label subscriptions. Bound API keys are revoked by default (revoke_keys=false unbinds them so the actor falls back to the key label). Pending or retrying deliveries become dead with reason member_deleted. Assigned records are unassigned, Watch List entries are removed, caller references stay and display as a deleted member, and Assignment Group roster rows are removed. Records themselves are kept.",
      inputSchema: schema(
        {
          id: { ...str, description: "Member id, handle, or name." },
          handle: { ...str, description: "Member handle if id is omitted." },
          revoke_keys: { type: "boolean", description: "Revoke bound API keys. Default true. False unbinds keys instead." },
          actor: str,
          actor_id: str,
          expected_version: { type: "integer" },
        },
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const key = optional(args, "id", 120) || optional(args, "handle", 80);
        if (!key) throw new Error("id or handle is required");
        const expectedVersion = await requireEntityVersion(await store.findMember(key), args, `Directory member not found: ${cut(key, 120)}`);
        const revokeRaw = args.revoke_keys ?? args.revokeKeys;
        const revokeKeys = revokeRaw === undefined
          ? true
          : !(revokeRaw === false || revokeRaw === "false" || revokeRaw === 0 || revokeRaw === "0");
        const deleted = await store.deleteMember(key, { revokeKeys, expectedVersion, actor: await actorFrom(args, ctx, store) });
        if (!deleted) throw new Error(`Directory member not found: ${cut(key, 120)}`);
        return {
          text: `Deleted Directory member ${deleted.member.name} (@${deleted.member.handle}). revoke_keys=${deleted.revokeKeys}; assigned_records=${deleted.preview.assignedRecords}; bound_keys=${deleted.preview.boundKeys}; pending_deliveries=${deleted.preview.pendingDeliveries}.`,
          target: deleted.member.id,
        };
      },
    },

    // 36. test_directory_webhook
    {
      name: "test_directory_webhook",
      description:
        "Send a test ping to a Directory member webhook as POST JSON with Authorization Bearer secret when configured. Returns HTTP status and latency. Never logs or returns the secret.",
      inputSchema: schema(
        {
          id: { ...str, description: "Member id, handle, or name." },
          actor: str,
          actor_id: str,
        },
        ["id"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const actor = await store.resolveActor(await actorFrom(args, ctx, store));
        const result = await store.testMemberWebhook(need(args, "id", 120), actor);
        if (!result.ok) throw new Error(result.text);
        return { text: `${result.text} status=${result.status ?? "n/a"} latency_ms=${result.latencyMs}` };
      },
    },

    {
      name: "list_webhook_deliveries",
      description:
        "List recent webhook delivery attempts with queue status, HTTP code, latency, delivery id, event id, and error details. Filter by ok, status, target_type, target_id, event, or record_id. Secrets and Authorization headers are never stored or returned.",
      inputSchema: schema({
        ok: { type: "boolean", description: "Filter by success (true) or failure (false)." },
        status: { ...str, description: "pending, retrying, delivered, or dead." },
        target_type: { ...str, description: "member, group, or global." },
        target_id: str,
        event: str,
        record_id: str,
        limit: { type: "number" },
        cursor: { ...str, description: "Opaque cursor from a previous nextCursor. Includes the Space." },
      }),
      async handler(args, ctx): Promise<McpToolResult> {
        const ok = args.ok === true ? true : args.ok === false ? false : undefined;
        const page = await store.listDeliveriesPage({
          ok,
          status: optional(args, "status", 20) || undefined,
          targetType: optional(args, "target_type", 20) || undefined,
          targetId: optional(args, "target_id", 120) || undefined,
          event: optional(args, "event", 40) || undefined,
          recordId: optional(args, "record_id", 120) || undefined,
          cursor: optional(args, "cursor", 400) || undefined,
          limit: typeof args.limit === "number" ? args.limit : 50,
        });
        const deliveries = page.deliveries;
        if (deliveries.length === 0) return { text: page.nextCursor ? `No webhook deliveries recorded yet.\nnextCursor: ${page.nextCursor}` : "No webhook deliveries recorded yet." };
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        const all = await store.listAllNotes(true);
        return {
          text: `${deliveries
            .map((d) => {
              const http = d.httpStatus ?? "n/a";
              const err = d.errorMessage ? ` | ${d.errorMessage}` : "";
              const next = d.nextAttemptAt ? ` next=${d.nextAttemptAt}` : "";
              const grandfathered = d.lanHttpGrandfathered ? " lan_http_grandfathered=true" : "";
              const payload = redactDeliveryPayloadJson(d.payloadJson, scope, projects, all);
              return `- ${d.id} [${d.status}] event_id=${d.eventId || "n/a"} ${d.targetType}:${d.targetName || d.targetId} ${d.event} HTTP ${http} ${d.latencyMs}ms attempts=${d.attemptCount}${next}${grandfathered}${err} payload=${payload}`;
            })
            .join("\n")}${page.nextCursor ? `\nnextCursor: ${page.nextCursor}` : ""}`,
        };
      },
    },

    {
      name: "retry_webhook_delivery",
      description: "Manually retry a failed webhook delivery by id. Retry checks that the delivery and the destination still share a Space; a mismatch is marked dead with reason space_mismatch. A missing or disabled destination is marked dead with reason destination_unavailable.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const updated = await store.retryDelivery(need(args, "id", 120));
        return {
          text: `Retried delivery ${updated.id}: ${updated.status} HTTP ${updated.httpStatus ?? "n/a"} attempts=${updated.attemptCount}${updated.errorMessage ? ` (${updated.errorMessage})` : ""}`,
          target: updated.id,
        };
      },
    },

    {
      name: "replay_failed_webhook_deliveries",
      description:
        "Replay dead/failed webhook deliveries. Optionally limit to one target_id. Replay checks that the delivery and the destination still share a Space. Delivery ids stay stable so receivers can drop duplicates. At-least-once delivery.",
      inputSchema: schema({
        target_id: { ...str, description: "Optional Directory member, group, or global webhook id." },
      }),
      async handler(args): Promise<McpToolResult> {
        const replayed = await store.replayFailedDeliveries(optional(args, "target_id", 120) || undefined);
        if (replayed.length === 0) return { text: "No dead webhook deliveries to replay." };
        return {
          text: replayed
            .map((d) => `- ${d.id} [${d.status}] ${d.targetType}:${d.targetName || d.targetId} attempts=${d.attemptCount}`)
            .join("\n"),
        };
      },
    },

    {
      name: "revoke_grandfathered_lan_http",
      description:
        "Stop delivering to grandfathered LAN HTTP webhook targets. Pending and retrying deliveries to those targets become dead with reason grandfathered_lan_http_revoked. Loopback HTTP and HTTPS targets are unchanged.",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const result = await store.revokeGrandfatheredLanHttp();
        return {
          text: `Revoked grandfathered LAN HTTP targets. dead_lettered=${result.deadLettered}. revoke_grandfathered_lan_http=${result.settings.revokeGrandfatheredLanHttp}.`,
        };
      },
    },

    {
      name: "list_changes",
      description:
        "Poll Board records changed since an opaque cursor. Filter by assigned_to, label/tag, and optional group. Returns next_cursor. The cursor is sequence-based so same-millisecond writes are not missed.",
      inputSchema: schema({
        cursor: { ...str, description: "Opaque cursor from a previous next_cursor. Omit to start from the beginning of the change log." },
        assigned_to: { ...str, description: "Directory member id, handle, or name." },
        label: { ...str, description: "Record label/tag such as for:local-agent." },
        group: { ...str, description: "Optional assignment group id, name, or slug." },
        limit: { type: "number" },
      }),
      async handler(args, ctx): Promise<McpToolResult> {
        const result = await store.listChanges({
          cursor: optional(args, "cursor", 200) || undefined,
          assignedTo: optional(args, "assigned_to", 120) || undefined,
          label: optional(args, "label", 48) || undefined,
          group: optional(args, "group", 120) || undefined,
          limit: typeof args.limit === "number" ? args.limit : 50,
        });
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        const visible = [];
        for (const change of result.changes) {
          const note = await store.getNoteById(change.recordId);
          if (note && noteVisible(note, scope, projects)) visible.push(change);
        }
        result.changes = visible;
        const lines = result.changes.map(
          (change) =>
            `- seq=${change.seq} ${change.changeKind} ${change.recordId} "${change.title}" status=${change.status || "open"} assigned_to=${change.assignedToId || "none"} tags=${change.tags.join(",") || "none"}`,
        );
        return {
          text: `${lines.join("\n") || "No changes."}\nnext_cursor: ${result.next_cursor}`,
        };
      },
    },

    {
      name: "add_comment",
      description: "Add a comment or work note to a record. Requires expected_version. Caller and Watch List are notified unless the actor is the recipient.",
      inputSchema: schema(
        {
          id: { ...str, description: "Record id or title." },
          comment: str,
          body: str,
          actor: str,
          actor_id: str,
          expected_version: { type: "integer" },
        },
        ["id"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        await assertBoundKeyActor(args, ctx, store);
        const found = await resolveNoteByNameOrId(store, need(args, "id", 200), undefined, ctx);
        const expectedVersion = await requireNoteVersion(store, found, args);
        const text = optional(args, "comment", 10_000) || optional(args, "body", 10_000);
        if (!text) throw new Error("comment is required");
        const updated = await store.appendToNote(found.id, text, { ...await actorFrom(args, ctx, store), expectedVersion });
        return { text: `Comment added to "${updated.title}" (id: ${updated.id}).`, target: updated.id };
      },
    },

    {
      name: "list_activity",
      description: "List the structured activity timeline for a record, including comments, work notes, and field-change events.",
      inputSchema: schema({
        id: { ...str, description: "Record id or title." },
        cursor: { ...str, description: "Opaque cursor from a previous nextCursor. Includes the Space." },
        limit: { type: "number", description: "Page size. Defaults to 50 when cursor or limit is set." },
      }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const found = await resolveNoteByNameOrId(store, need(args, "id", 200), undefined, ctx);
        const cursor = optional(args, "cursor", 400) || undefined;
        const limit = typeof args.limit === "number" ? args.limit : undefined;
        const page = await store.listActivityPage(found.id, {
          cursor,
          limit: cursor || limit ? (limit ?? 50) : undefined,
        });
        const activity = page.activity;
        return {
          text: `${activity
            .map((item) => {
              const who = item.actorHandle ? `@${item.actorHandle}` : item.actorName || "system";
              const body = item.body ? `\n  ${item.body}` : "";
              return `- ${item.createdAt} ${item.kind} by ${who}: ${item.summary}${body}`;
            })
            .join("\n")}${page.nextCursor ? `\nnextCursor: ${page.nextCursor}` : ""}`,
          target: found.id,
        };
      },
    },

    {
      name: "list_group_members",
      description: "List Directory members on an assignment group roster.",
      inputSchema: schema({ id: { ...str, description: "Group id, name, or slug." } }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const members = await store.listGroupMembers(need({ ...args, id: args.id ?? args.group }, "id", 120));
        if (members.length === 0) return { text: "This assignment group has no members yet." };
        return { text: members.map((m) => `- ${m.name} (@${m.handle}) [${m.kind}] id: ${m.id}`).join("\n") };
      },
    },

    {
      name: "add_group_member",
      description: "Add a Directory member to an assignment group roster. Requires expected_version for the group.",
      inputSchema: schema(
        {
          id: { ...str, description: "Group id, name, or slug." },
          member: { ...str, description: "Directory member id, handle, or name." },
          expected_version: { type: "integer" },
        },
        ["id", "member"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const expectedVersion = await requireEntityVersion(await store.getGroup(id), args, `Assignment group not found: ${id}`);
        const members = await store.addGroupMember(id, need(args, "member", 120), expectedVersion);
        const group = await store.getGroup(id);
        return { text: `Group roster now has ${members.length} member(s). version: ${group?.version ?? ""}\n${members.map((m) => `- ${m.name} (@${m.handle})`).join("\n")}` };
      },
    },

    {
      name: "remove_group_member",
      description: "Remove a Directory member from an assignment group roster. Requires expected_version for the group.",
      inputSchema: schema(
        {
          id: { ...str, description: "Group id, name, or slug." },
          member: { ...str, description: "Directory member id, handle, or name." },
          expected_version: { type: "integer" },
        },
        ["id", "member"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const expectedVersion = await requireEntityVersion(await store.getGroup(id), args, `Assignment group not found: ${id}`);
        const members = await store.removeGroupMember(id, need(args, "member", 120), expectedVersion);
        const group = await store.getGroup(id);
        return { text: `Group roster now has ${members.length} member(s). version: ${group?.version ?? ""}` };
      },
    },

    {
      name: "update_project",
      description: "Rename a project and/or edit its description by id, name, or slug. Requires expected_version. A rename bumps the version of every record in that project.",
      inputSchema: schema(
        {
          id: { ...str, description: "Project id, name, or slug." },
          name: str,
          description: str,
          expected_version: { type: "integer" },
        },
        ["id"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const projects = await store.listProjects(true);
        const needle = id.toLowerCase();
        const current = projects.find((project) => project.id === id || project.slug === needle || project.name.toLowerCase() === needle) ?? null;
        const expectedVersion = await requireEntityVersion(current, args, `Project not found: ${id}`);
        const updated = await store.updateProject(id, {
          expectedVersion,
          ...(args.name !== undefined ? { name: cut(args.name, 80) } : {}),
          ...(args.description !== undefined ? { description: cut(args.description, 400) } : {}),
        });
        return {
          text: `Updated project "${updated.name}" (id: ${updated.id}, slug: ${updated.slug}).`,
          target: updated.id,
        };
      },
    },

    {
      name: "add_watcher",
      description: "Add a Directory member to a record Watch List without replacing the existing watchers. Requires expected_version.",
      inputSchema: schema(
        {
          id: { ...str, description: "Record id or title." },
          member: { ...str, description: "Directory member id, handle, or name." },
          actor: str,
          actor_id: str,
          expected_version: { type: "integer" },
        },
        ["id", "member"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const found = await resolveNoteByNameOrId(store, need(args, "id", 200), undefined, ctx);
        const member = need(args, "member", 120);
        if (!(await store.findMember(member))) throw new Error(`Directory member not found: ${member}`);
        const expectedVersion = await requireNoteVersion(store, found, args);
        const updated = await store.addWatcher(found.id, member, { ...await actorFrom(args, ctx, store), expectedVersion });
        return {
          text: `Watch List for "${updated.title}": ${updated.watchers.map((m) => `@${m.handle}`).join(", ") || "(empty)"}`,
          target: updated.id,
        };
      },
    },

    {
      name: "remove_watcher",
      description: "Remove a Directory member from a record Watch List without replacing the remaining watchers. Requires expected_version.",
      inputSchema: schema(
        {
          id: { ...str, description: "Record id or title." },
          member: { ...str, description: "Directory member id, handle, or name." },
          actor: str,
          actor_id: str,
          expected_version: { type: "integer" },
        },
        ["id", "member"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const found = await resolveNoteByNameOrId(store, need(args, "id", 200), undefined, ctx);
        const member = need(args, "member", 120);
        if (!(await store.findMember(member))) throw new Error(`Directory member not found: ${member}`);
        const expectedVersion = await requireNoteVersion(store, found, args);
        const updated = await store.removeWatcher(found.id, member, { ...await actorFrom(args, ctx, store), expectedVersion });
        return {
          text: `Watch List for "${updated.title}": ${updated.watchers.map((m) => `@${m.handle}`).join(", ") || "(empty)"}`,
          target: updated.id,
        };
      },
    },

    {
      name: "test_group_webhook",
      description: "Send a test ping to an assignment group webhook. Never logs or returns the Bearer secret.",
      inputSchema: schema(
        {
          id: { ...str, description: "Group id, name, or slug." },
          actor: str,
          actor_id: str,
        },
        ["id"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const actor = await store.resolveActor(await actorFrom(args, ctx, store));
        const result = await store.testGroupWebhook(need(args, "id", 120), actor);
        if (!result.ok) throw new Error(result.text);
        return { text: `${result.text} status=${result.status ?? "n/a"} latency_ms=${result.latencyMs}` };
      },
    },

    {
      name: "list_global_webhooks",
      description: "List optional global firehose webhooks, their label filters, and version. Empty filters fire for every record. Includes such as for:alfred limit the hook; excludes such as -watchdog skip matching records and win over includes. Bearer secrets are never returned; has_bearer indicates whether a secret is stored.",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const hooks = await store.listHooks();
        if (hooks.length === 0) return { text: "No global firehose webhooks configured." };
        return {
          text: hooks
            .map((h) => `- ${h.name} (${h.environment}) ${h.url} | has_bearer: ${h.hasBearer} | has_signing_secret: ${h.hasSigningSecret} | label_filters: ${h.webhookLabels.join(",") || "none"} | version: ${h.version} | id: ${h.id}`)
            .join("\n"),
        };
      },
    },

    {
      name: "create_global_webhook",
      description: "Create or update a global firehose webhook in the current Space. Updating an existing hook requires expected_version. A new hook generates an HMAC secret by default. A cleared signing secret stays cleared on later edits. webhook_enabled turns the hook on or off; setting a URL on a hook that had none turns it on unless webhook_enabled is false. webhook_labels accepts include labels such as for:alfred and exclude labels such as -watchdog. Empty filters fire for every record in that Space. Excludes win over includes. A hook cannot receive another Space's events. Secrets are encrypted at rest and never returned.",
      inputSchema: schema(
        {
          name: str,
          url: str,
          bearer: str,
          signing_secret: str,
          generate_signing_secret: { type: "boolean" },
          webhook_enabled: { type: "boolean", description: "Turn the global hook on or off." },
          webhook_labels: { type: "array", items: str, description: "Include labels, or excludes prefixed with -, e.g. for:alfred or -watchdog." },
          environment: { ...str, description: "all, preview, or production." },
          id: str,
          expected_version: { type: "integer" },
        },
        ["name", "url"],
      ),
      async handler(args): Promise<McpToolResult> {
        const envRaw = optional(args, "environment", 20);
        const environment = envRaw === "preview" || envRaw === "production" ? envRaw : "all";
        const hookId = optional(args, "id", 120) || undefined;
        let expectedVersion: number | undefined;
        if (hookId) {
          const hooks = await store.listHooks();
          expectedVersion = await requireEntityVersion(hooks.find((hook) => hook.id === hookId) ?? null, args, "Webhook not found");
        }
        store.lastGeneratedSigningSecret = "";
        const hook = await store.saveHook({
          id: hookId,
          expectedVersion,
          name: need(args, "name", 80),
          url: need(args, "url", 500),
          bearer: optional(args, "bearer", 500) || undefined,
          signingSecret: optional(args, "signing_secret", 500) || undefined,
          generateSigningSecret: args.generate_signing_secret === true,
          webhookEnabled: args.webhook_enabled !== undefined ? args.webhook_enabled === true : undefined,
          webhookLabels: args.webhook_labels !== undefined ? parseLabelFilters(args.webhook_labels, { strict: true }).entries : undefined,
          environment,
        });
        const shown = store.lastGeneratedSigningSecret
          ? ` signing_secret (shown once): ${store.lastGeneratedSigningSecret}`
          : "";
        store.lastGeneratedSigningSecret = "";
        return {
          text: `Global webhook "${hook.name}" saved (id: ${hook.id}, has_bearer: ${hook.hasBearer}, has_signing_secret: ${hook.hasSigningSecret}, label_filters: ${hook.webhookLabels.join(",") || "none"}).${shown}`,
          target: hook.id,
        };
      },
    },

    {
      name: "delete_global_webhook",
      description: "Delete a global firehose webhook by id and cancel its queued deliveries. Requires expected_version.",
      inputSchema: schema({ id: str, expected_version: { type: "integer" } }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const hooks = await store.listHooks();
        const expectedVersion = await requireEntityVersion(hooks.find((hook) => hook.id === id) ?? null, args, "Webhook not found");
        const ok = await store.deleteHook(id, expectedVersion);
        if (!ok) throw new Error("Webhook not found");
        return { text: `Deleted global webhook ${cut(args.id, 120)}.` };
      },
    },

    {
      name: "test_global_webhook",
      description: "Send a test ping to a global firehose webhook. Never logs or returns the Bearer secret.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const result = await store.testGlobalWebhook(need(args, "id", 120));
        if (!result.ok) throw new Error(result.text);
        return { text: `${result.text} status=${result.status ?? "n/a"} latency_ms=${result.latencyMs}` };
      },
    },

    {
      name: "link_records",
      description:
        "Link two Board records. kind is blocked_by (from is blocked by to) or related_to. Self-links and blocked_by cycles are rejected. Requires expected_version for the from record. A successful link bumps both records and commits with the version check. A bound key may not pass actor, actor_id, or actor_handle for another member.",
      inputSchema: schema(
        {
          from_id: str,
          to_id: str,
          kind: { ...str, description: "blocked_by or related_to" },
          actor: str,
          actor_id: str,
          expected_version: { type: "integer" },
        },
        ["from_id", "to_id", "kind"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const fromId = need(args, "from_id", 120);
        const toId = need(args, "to_id", 120);
        const kind = need(args, "kind", 20);
        const from = await store.getNoteById(fromId) ? await requireVisibleNote(store, fromId, ctx) : await resolveNoteByNameOrId(store, fromId, undefined, ctx);
        const to = await store.getNoteById(toId) ? await requireVisibleNote(store, toId, ctx) : await resolveNoteByNameOrId(store, toId, undefined, ctx);
        const expectedVersion = await requireNoteVersion(store, from, args);
        const link = await store.linkRecords(from.id, to.id, kind, { ...await actorFrom(args, ctx, store), expectedVersion });
        return { text: `Linked ${link.fromId} ${link.kind} ${link.toId}. version: ${link.version}`, target: link.fromId };
      },
    },

    {
      name: "unlink_records",
      description: "Remove a blocked_by or related_to link between two Board records. Requires expected_version for the from record. A successful unlink bumps the version of both records.",
      inputSchema: schema(
        {
          from_id: str,
          to_id: str,
          kind: { ...str, description: "blocked_by or related_to" },
          actor: str,
          actor_id: str,
          expected_version: { type: "integer" },
        },
        ["from_id", "to_id", "kind"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const fromId = need(args, "from_id", 120);
        const toId = need(args, "to_id", 120);
        const kind = need(args, "kind", 20);
        const from = await store.getNoteById(fromId) ? await requireVisibleNote(store, fromId, ctx) : await resolveNoteByNameOrId(store, fromId, undefined, ctx);
        const to = await store.getNoteById(toId) ? await requireVisibleNote(store, toId, ctx) : await resolveNoteByNameOrId(store, toId, undefined, ctx);
        const expectedVersion = await requireNoteVersion(store, from, args);
        const result = await store.unlinkRecords(from.id, to.id, kind, { ...await actorFrom(args, ctx, store), expectedVersion });
        return { text: result.removed ? `Unlinked ${fromId} ${kind} ${toId}. version: ${result.version}` : "No matching link found.", target: fromId };
      },
    },

    {
      name: "list_record_links",
      description: "List parent, subtasks, blocked_by, blocking, and related_to links for a Board record.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const listed = await store.listRecordLinks(need(args, "id", 120));
        const scope = scopeFromIdentity(ctx.identity);
        const projects = await store.listProjects(true);
        const all = await store.listAllNotes(true);
        const visibleIds = visibleNoteIds(all, scope, projects);
        const subtasks = listed.subtasks.filter((item) => visibleIds.has(item.id));
        const relatedTo = listed.relatedTo.filter((item) => visibleIds.has(item.id));
        const blockedBy = listed.blockedBy.filter((item) => visibleIds.has(item.id));
        const blocking = listed.blocking.filter((item) => visibleIds.has(item.id));
        const parentId = listed.parent && visibleIds.has(listed.parent.id) ? listed.parent.id : "";
        const lines = [
          `id: ${listed.record.id}`,
          `parent_id: ${parentId}`,
          `subtasks: ${subtasks.map((item) => item.id).join(", ") || "(none)"}`,
          `blocked_by: ${blockedBy.map((item) => `${item.id} (${item.status || "open"})`).join(", ") || "(none)"}`,
          `blocking: ${blocking.map((item) => item.id).join(", ") || "(none)"}`,
          `related_to: ${relatedTo.map((item) => item.id).join(", ") || "(none)"}`,
        ];
        return { text: lines.join("\n"), target: listed.record.id };
      },
    },

    {
      name: "list_subtasks",
      description: "List child records whose parent_id matches the given Board record.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        let subtasks = await store.listSubtasks(need(args, "id", 120));
        const scope = scopeFromIdentity(ctx.identity);
        if (scope) {
          const projects = await store.listProjects(true);
          subtasks = subtasks.filter((note) => noteVisible(note, scope, projects));
        }
        if (subtasks.length === 0) return { text: "No subtasks." };
        return { text: subtasks.map(lineFor).join("\n\n") };
      },
    },

    {
      name: "rotate_api_key",
      description:
        "Create a replacement API key with the same label, note, member binding, Space, and scopes. The response includes oldKeyStillActive: true, the old key id and prefix, and the message \"old key still active, revoke it when clients are switched\". The new secret is shown once. The old secret is never returned.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        if (!keys) throw new Error("Key store is required to rotate an API key");
        const id = need(args, "id", 120);
        const previous = await keys.getKey(id);
        const rotated = await keys.rotateKey(id, ctx.identity.label || "admin");
        if (!previous || !rotated) throw new ScopeError(NOT_FOUND, 404, -32004);
        return {
          text: JSON.stringify({
            oldKeyStillActive: true,
            oldKeyId: previous.id,
            oldKeyPrefix: previous.tokenPrefix,
            message: "old key still active, revoke it when clients are switched",
            key: rotated.key,
            token: rotated.token,
          }),
          target: rotated.key.id,
        };
      },
    },
    {
      name: "delete_api_key",
      description:
        "Delete a revoked API key. An active key must be revoked first. The revoked-keys denylist keeps the key id and token hash.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args, ctx): Promise<McpToolResult> {
        if (!keys) throw new Error("Key store is required to delete an API key");
        const id = need(args, "id", 120);
        try {
          const deleted = await keys.deleteRevokedKey(id, ctx.identity.label || "admin");
          return { text: `Deleted revoked key ${deleted.label} (${deleted.tokenPrefix}).`, target: deleted.id };
        } catch (err) {
          if (err instanceof KeyDeleteError && err.reason === "not_found") {
            throw new ScopeError(NOT_FOUND, 404, -32004);
          }
          throw err;
        }
      },
    },
    {
      name: "purge_note",
      description: "Permanently delete a record. Admin only.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        await store.purgeNote(id);
        return { text: `Purged ${id}.`, target: id };
      },
    },
    {
      name: "create_label",
      description: "Create a label in the current Space.",
      inputSchema: schema({ name: str }, ["name"]),
      async handler(args): Promise<McpToolResult> {
        const label = await store.createLabel(need(args, "name", 48));
        return { text: `Created label ${label.name}.` };
      },
    },
    {
      name: "rename_label",
      description: "Rename a label. Requires expected_version. Key restrictions that used the old name are updated. Affected records bump once.",
      inputSchema: schema({ name: str, new_name: str, expected_version: { type: "integer" } }, ["name", "new_name"]),
      async handler(args): Promise<McpToolResult> {
        const name = need(args, "name", 48).trim().toLowerCase();
        const labels = await store.listLabels();
        const current = labels.find((item) => item.name === name) ?? null;
        const expectedVersion = await requireEntityVersion(current, args, `Label not found: ${name}`);
        const renamed = await store.renameLabel(name, need(args, "new_name", 48), expectedVersion);
        return { text: `Renamed label to ${renamed.name}. version: ${renamed.version}` };
      },
    },
    {
      name: "delete_label",
      description: "Delete a label. Requires expected_version. Restricted keys that lose their last label stay restricted and match nothing. Hooks that lose their last include or exclude filter are turned off.",
      inputSchema: schema({ name: str, expected_version: { type: "integer" } }, ["name"]),
      async handler(args): Promise<McpToolResult> {
        const name = need(args, "name", 48).trim().toLowerCase();
        const labels = await store.listLabels();
        const current = labels.find((item) => item.name === name) ?? null;
        const expectedVersion = await requireEntityVersion(current, args, `Label not found: ${name}`);
        await store.deleteLabel(name, expectedVersion);
        const warning = store.lastLabelDeleteWarning ? ` ${store.lastLabelDeleteWarning}` : "";
        return { text: `Deleted label ${name}.${warning}` };
      },
    },
    {
      name: "get_settings",
      description: "Read Board settings visible to the caller.",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const settings = await store.getSettings();
        return { text: JSON.stringify(settings) };
      },
    },
    {
      name: "sweep_overdue",
      description:
        "Escalate overdue Board records once. Fires Assigned To, Caller, and Watch List webhooks with event escalated. Already-escalated records are skipped.",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const result = await store.sweepOverdue();
        return {
          text: `Escalated ${result.recordIds.length} record(s) (due: ${result.due}, sla: ${result.sla}).`,
        };
      },
    },
  ];

  const recordTools = new Set([
    "get_note",
    "read_note",
    "update_note",
    "append_to_note",
    "add_to_named_note",
    "claim",
    "complete",
    "reopen_note",
    "add_comment",
    "set_project",
    "set_tags",
    "add_watcher",
    "remove_watcher",
    "link_records",
    "unlink_records",
    "delete_note",
    "restore_note",
    "list_activity",
    "list_record_links",
    "list_subtasks",
    "purge_note",
  ]);

  for (const tool of tools) {
    const inner = tool.handler;
    tool.handler = async (args, ctx) => {
      const scope = scopeFromIdentity(ctx.identity);
      const projects = await store.listProjects(true);
      ctx.redactConflictCurrent = async (current) => {
        const all = await store.listAllNotes(true);
        return redactConflictPayload(current, scope, projects, all);
      };
      if (tool.name === "create_note" || tool.name === "capture" || tool.name === "leave_handoff" || tool.name === "open_daily_note" || tool.name === "add_to_named_note") {
        const defaults = applyCreateDefaults(
          scope,
          {
            project: typeof args.project === "string" ? args.project : undefined,
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          },
          projects,
        );
        if (defaults.project) args.project = defaults.project;
        if (defaults.tags) args.tags = defaults.tags;
      }
      if (recordTools.has(tool.name)) {
        const refs = [
          args.id,
          args.from_id,
          args.to_id,
          args.record_id,
          args.parent_id,
          ...(Array.isArray(args.related_to) ? args.related_to : []),
          ...(Array.isArray(args.blocked_by) ? args.blocked_by : []),
        ].map((value) => String(value ?? "").trim()).filter(Boolean);
        for (const rawId of refs) {
          const note = await store.getNoteById(rawId);
          if (note) assertNoteVisible(note, scope, projects);
        }
        const titleRef = String(args.name ?? args.id ?? "").trim();
        if (titleRef && tool.name !== "add_to_named_note") {
          try {
            const resolved = await resolveNoteByNameOrId(store, titleRef, undefined, ctx);
            assertNoteVisible(resolved, scope, projects);
          } catch (err) {
            if (await store.getNoteById(titleRef)) throw err;
            const { notes } = await scopedCandidates(store, ctx, true);
            const hiddenHit = matchesByName(await store.listAllNotes(true), titleRef).some((note) => !notes.some((item) => item.id === note.id));
            if (hiddenHit) throw new ScopeError(NOT_FOUND, 404, -32004);
            if (!(err instanceof Error) || !/not found/i.test(err.message)) throw err;
          }
        }
      }
      if (scope && (tool.name === "update_note" || tool.name === "set_project" || tool.name === "set_tags")) {
        const rawId = String(args.id ?? "").trim();
        const existing = rawId ? await store.getNoteById(rawId) : null;
        if (existing) {
          assertMoveAllowed(
            scope,
            {
              project: typeof args.project === "string" ? args.project : existing.project,
              tags: Array.isArray(args.tags) ? args.tags.map(String) : existing.tags,
              audience: typeof args.for === "string" ? args.for : existing.audience,
            },
            projects,
          );
        }
      }
      const result = await inner(args, ctx);
      return result;
    };
  }

  return defineToolModule({
    name: "notes",
    version: "0.2.0",
    description:
      "Collaborative Board with Directory users/bots, caller/assigned_to/watch_list ownership, optional assignment groups and rosters, activity timeline, signed webhook delivery queue, label routing, changed-since polling, parent/subtask links, due dates, and webhook-first routing. Results are limited to the caller's Space. Authenticate with an omcp_ API key. Do not use the Board admin password, setup code, or ADMIN_TOKEN.",
    tools,
  });
}
