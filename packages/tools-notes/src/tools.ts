import {
  defineToolModule,
  type JsonSchema,
  type McpCallContext,
  type McpToolDefinition,
  type McpToolModule,
  type McpToolResult,
} from "@open-mcp/core";
import { alreadyShipped, namesPerson, normalizeTags, slugify, titleScore } from "./match.js";
import type { NotesStore } from "./store.js";
import type { BoardNote } from "./types.js";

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

function lineFor(note: BoardNote): string {
  const tags = note.tags.length ? `\n  tags: ${note.tags.join(", ")}` : "";
  const who = note.audience ? `\n  for: ${note.audience}` : "";
  const claimed = note.claimedBy ? `\n  claimed_by: ${note.claimedBy}` : "";
  const status = note.kind === "note" && !note.status ? "" : `\n  status: ${note.status || "open"}`;
  return `- ${titleOf(note)}\n  id: ${note.id}\n  project: ${note.project || "Unsorted"}\n  folder: ${note.folder || "Notes"}\n  source: ${note.source || "Unknown"}${who}${status}${claimed}${tags}\n  updated: ${note.updatedAt}\n  preview: ${snippet(note.body) || "Empty"}`;
}

function formatFullNote(note: BoardNote): string {
  const lines = [
    `# ${titleOf(note)}`,
    `id: ${note.id}`,
    `project: ${note.project || "Unsorted"}`,
    `folder: ${note.folder || "Notes"}`,
    `kind: ${note.kind}`,
    `source: ${note.source || "Unknown"}`,
  ];
  if (note.audience) lines.push(`for: ${note.audience}`);
  if (note.status) lines.push(`status: ${note.status}`);
  if (note.priority) lines.push(`priority: ${note.priority}`);
  if (note.claimedBy) lines.push(`claimed_by: ${note.claimedBy}`);
  if (note.tags.length) lines.push(`tags: ${note.tags.join(", ")}`);
  if (note.trashedAt) lines.push(`trashed_at: ${note.trashedAt}`);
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

async function resolveNoteByNameOrId(
  store: NotesStore,
  nameOrId: string,
  project?: string,
): Promise<BoardNote> {
  const byId = await store.getNoteById(nameOrId);
  if (byId && !byId.trashedAt) return byId;

  let notes = await store.listAllNotes(false);
  if (project) {
    const pSlug = slugify(project);
    notes = notes.filter((n) => slugify(n.project) === pSlug);
  }
  const matches = matchesByName(notes, nameOrId);
  if (matches.length === 0) throw new Error(`No matching note found for "${nameOrId}"`);
  return matches[0];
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

export function createNotesToolModule(store: NotesStore): McpToolModule {
  const tools: McpToolDefinition[] = [
    // 1. pickup
    {
      name: "pickup",
      description:
        "Return open handoffs waiting for this caller or a specified assignment group ('for'). Skips empty and already completed cards.",
      inputSchema: schema({
        project: { ...str, description: "Optional project name to filter by." },
        for: { ...str, description: "Assignment group or assignee name. Defaults to caller's key label." },
      }),
      async handler(args, ctx): Promise<McpToolResult> {
        const target = optional(args, "for", 80) || callerLabel(ctx);
        const project = optional(args, "project", 80);
        const projectSlug = project ? slugify(project) : "";

        const notes = await store.listAllNotes(false);
        const waiting = notes.filter((note) => {
          if (note.kind === "note") return false;
          if (!waitingOn(note)) return false;
          if (!namesPerson(note.audience, target)) return false;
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
        "Create a handoff card for another agent or assignment group. Project is optional and defaults to Inbox when omitted. Put the full document in body. The caller's key label is stamped as source.",
      inputSchema: schema(
        {
          project: { ...str, description: "Optional project name (defaults to Inbox when omitted)." },
          title: str,
          body: { ...str, description: "Full handoff document or instructions." },
          for: { ...str, description: "Assignment group or agent who should pick this up." },
          left_to_do: { ...str, description: "Optional open steps, one per line." },
        },
        ["title", "body", "for"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const project = optional(args, "project", 80);
        const title = need(args, "title", 200);
        const rawBody = need(args, "body", 90_000);
        const targetFor = need(args, "for", 80);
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
          tags: ["handoff"],
          kind: "handoff",
          audience: targetFor,
          status: "open",
        });

        return {
          text: `Handoff created for ${note.audience} in ${note.project}.\nid: ${note.id}\ntitle: ${note.title}`,
          target: note.id,
        };
      },
    },

    // 3. claim
    {
      name: "claim",
      description: "Claim an open handoff or task by title or id so another agent does not take it.",
      inputSchema: schema({ name: str, project: str }, ["name"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = need(args, "name", 200);
        const project = optional(args, "project", 80);
        const found = await resolveNoteByNameOrId(store, name, project);
        const claimer = callerLabel(ctx);
        const updated = await store.updateNote(found.id, {
          status: "claimed",
          claimedBy: claimer,
        });
        return {
          text: `Claimed "${updated.title}" (id: ${updated.id}) as ${claimer}.`,
          target: updated.id,
        };
      },
    },

    // 4. complete
    {
      name: "complete",
      description: "Mark a handoff or task as done, optionally appending a short completion note.",
      inputSchema: schema({ name: str, note: str, project: str }, ["name"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = need(args, "name", 200);
        const project = optional(args, "project", 80);
        const completionNote = optional(args, "note", 10_000);
        const found = await resolveNoteByNameOrId(store, name, project);
        const actor = callerLabel(ctx);

        const body = completionNote
          ? `${found.body.trimEnd()}\n\n---\nCompleted by ${actor}: ${completionNote}`
          : found.body;

        const updated = await store.updateNote(found.id, {
          status: "done",
          body,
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
      async handler(): Promise<McpToolResult> {
        const notes = await store.listAllNotes(false);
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
          for: { ...str, description: "Assignee or group. Required when folder is Handoff." },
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
        const audience = optional(args, "for", 80);
        const isHandoff = folder.toLowerCase() === "handoff";

        const note = await store.createNote({
          title,
          body: text,
          project,
          folder,
          source,
          audience,
          kind: isHandoff ? "handoff" : "note",
          tags: isHandoff ? ["handoff"] : [],
          status: isHandoff ? "open" : "",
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
      description: "Append text to an existing note matched by title, or create it if no match exists.",
      inputSchema: schema({ name: str, text: str, project: str, folder: str }, ["name", "text"]),
      async handler(args, ctx): Promise<McpToolResult> {
        const name = need(args, "name", 200);
        const text = need(args, "text", 50_000);
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80) || "Notes";

        const notes = await store.listAllNotes(false);
        const matches = matchesByName(notes, name);
        if (matches.length > 0) {
          const updated = await store.appendToNote(matches[0].id, text);
          return {
            text: `Appended to "${updated.title}" (id: ${updated.id}).`,
            target: updated.id,
          };
        }

        const created = await store.createNote({
          title: name,
          body: text,
          project,
          folder,
          source: callerLabel(ctx),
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
      async handler(args): Promise<McpToolResult> {
        const query = need(args, "query", 200).toLowerCase();
        const terms = query.split(/\s+/).filter((t) => t.length > 1);
        const notes = await store.listAllNotes(false);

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
      async handler(): Promise<McpToolResult> {
        const notes = await store.listAllNotes(false);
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
      description: "Read a note by title (or id).",
      inputSchema: schema({ name: str }, ["name"]),
      async handler(args): Promise<McpToolResult> {
        const name = need(args, "name", 200);
        const note = await resolveNoteByNameOrId(store, name);
        return { text: formatFullNote(note), target: note.id };
      },
    },

    // 11. list_notes
    {
      name: "list_notes",
      description:
        "List notes newest first. Skips trash unless include_trashed is true. Pass 'for' to list only open handoffs/tasks assigned to that group.",
      inputSchema: schema({
        project: str,
        folder: str,
        for: str,
        include_trashed: { type: "boolean" },
      }),
      async handler(args): Promise<McpToolResult> {
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80).toLowerCase();
        const targetFor = optional(args, "for", 80);
        const includeTrashed = Boolean(args.include_trashed);

        let notes = await store.listAllNotes(includeTrashed);
        if (project) {
          const pSlug = slugify(project);
          notes = notes.filter((n) => slugify(n.project) === pSlug);
        }
        if (folder) {
          notes = notes.filter((n) => n.folder.toLowerCase() === folder);
        }
        if (targetFor) {
          notes = notes.filter((n) => namesPerson(n.audience, targetFor) && !alreadyShipped(n));
        }

        if (notes.length === 0) {
          return { text: "No matching notes found." };
        }
        return { text: notes.map(lineFor).join("\n\n") };
      },
    },

    // 12. list_projects
    {
      name: "list_projects",
      description: "List registered projects and project names currently in use on the board.",
      inputSchema: schema({
        include_archived: { type: "boolean" },
      }),
      async handler(args): Promise<McpToolResult> {
        const includeArchived = Boolean(args.include_archived);
        const [projects, notes] = await Promise.all([
          store.listProjects(includeArchived),
          store.listAllNotes(false),
        ]);

        const counts = new Map<string, number>();
        for (const note of notes) {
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
          return `- ${p.name} (slug: ${p.slug}, notes: ${count})${archived}${desc}`;
        });
        return { text: lines.join("\n") || "No active projects." };
      },
    },

    // 13. get_note
    {
      name: "get_note",
      description: "Read one note by id, including metadata and tags.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const note = await store.getNoteById(id);
        if (!note) throw new Error(`Note not found: ${id}`);
        return { text: formatFullNote(note), target: note.id };
      },
    },

    // 14. search_notes
    {
      name: "search_notes",
      description: "Search titles, bodies, projects, and tags across non-trashed notes.",
      inputSchema: schema({ query: str }, ["query"]),
      async handler(args): Promise<McpToolResult> {
        const query = need(args, "query", 200).toLowerCase();
        const notes = await store.listAllNotes(false);
        const hits = notes.filter((n) => {
          const hay = `${n.title} ${n.body} ${n.project} ${n.folder} ${n.audience} ${n.tags.join(" ")}`.toLowerCase();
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
        "Create a note. Project defaults to Inbox when omitted. Set 'for' when creating a handoff (Handoff folder or handoff tag).",
      inputSchema: schema(
        {
          title: str,
          body: str,
          project: str,
          folder: str,
          tags: { type: "array", items: str },
          for: { ...str, description: "Assignment group or assignee. Required for handoffs." },
          priority: { ...str, description: "Optional priority: low, normal, high, or critical." },
        },
        ["title"],
      ),
      async handler(args, ctx): Promise<McpToolResult> {
        const title = need(args, "title", 200);
        const body = optional(args, "body", 100_000);
        const project = optional(args, "project", 80);
        const folder = optional(args, "folder", 80) || "Notes";
        const tags = normalizeTags(args.tags ?? []);
        const audience = optional(args, "for", 80);
        const priority = optional(args, "priority", 20);

        const note = await store.createNote({
          title,
          body,
          project,
          folder,
          tags,
          audience,
          source: callerLabel(ctx),
          ...(priority ? { priority } : {}),
        });
        return {
          text: `Created note "${note.title}"\nid: ${note.id}\nproject: ${note.project}${note.audience ? `\nfor: ${note.audience}` : ""}`,
          target: note.id,
        };
      },
    },

    // 16. update_note
    {
      name: "update_note",
      description: "Update the title, body, project, folder, tags, or assignee ('for') of a note.",
      inputSchema: schema(
        {
          id: str,
          title: str,
          body: str,
          project: str,
          folder: str,
          for: str,
          tags: { type: "array", items: str },
          priority: { ...str, description: "Optional priority: low, normal, high, or critical." },
        },
        ["id"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const updated = await store.updateNote(id, {
          ...(args.title !== undefined ? { title: cut(args.title, 200) } : {}),
          ...(args.body !== undefined ? { body: String(args.body ?? "") } : {}),
          ...(args.project !== undefined ? { project: cut(args.project, 80) } : {}),
          ...(args.folder !== undefined ? { folder: cut(args.folder, 80) } : {}),
          ...(args.for !== undefined ? { audience: cut(args.for, 80) } : {}),
          ...(args.tags !== undefined ? { tags: normalizeTags(args.tags) } : {}),
          ...(args.priority !== undefined ? { priority: cut(args.priority, 20) } : {}),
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
      description: "Append text to a note body by id.",
      inputSchema: schema({ id: str, text: str }, ["id", "text"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const text = need(args, "text", 50_000);
        const updated = await store.appendToNote(id, text);
        return {
          text: `Appended to "${updated.title}" (id: ${updated.id}).`,
          target: updated.id,
        };
      },
    },

    // 18. set_project
    {
      name: "set_project",
      description: "Move a note into a project.",
      inputSchema: schema({ id: str, project: str }, ["id", "project"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const project = need(args, "project", 80);
        const updated = await store.updateNote(id, { project });
        return {
          text: `Moved "${updated.title}" to project ${updated.project}.`,
          target: updated.id,
        };
      },
    },

    // 19. set_tags
    {
      name: "set_tags",
      description: "Replace a note's tags.",
      inputSchema: schema({ id: str, tags: { type: "array", items: str } }, ["id", "tags"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const tags = normalizeTags(args.tags ?? []);
        const updated = await store.updateNote(id, { tags });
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
        return {
          text: `${created ? "Created" : "Opened"} daily note for ${note.dailyOn}:\n\n${formatFullNote(note)}`,
          target: note.id,
        };
      },
    },

    // 21. delete_note
    {
      name: "delete_note",
      description: "Move a note to trash (soft delete).",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const trashed = await store.trashNote(id);
        return {
          text: `Moved "${trashed.title}" (id: ${trashed.id}) to trash.`,
          target: trashed.id,
        };
      },
    },

    // 22. restore_note
    {
      name: "restore_note",
      description: "Restore a trashed note.",
      inputSchema: schema({ id: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const restored = await store.restoreNote(id);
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
        "Import notes from a board export array. Matches by id; does not delete existing notes; skips notes whose existing updatedAt is newer or equal.",
      inputSchema: schema({ notes: { type: "array", items: { type: "object" } } }, ["notes"]),
      async handler(args): Promise<McpToolResult> {
        const list = Array.isArray(args.notes) ? (args.notes as Record<string, unknown>[]) : [];
        const result = await store.importBoard(list);
        return {
          text: `Import complete: ${result.imported} imported, ${result.updated} updated, ${result.skipped} skipped.`,
        };
      },
    },

    // ---- Board Management Tools (7) ----

    // 25. reopen_note
    {
      name: "reopen_note",
      description: "Reopen a completed or claimed handoff/task back to open status and clear claimed_by.",
      inputSchema: schema({ id: str, for: str }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const nextFor = optional(args, "for", 80);
        const updated = await store.updateNote(id, {
          status: "open",
          claimedBy: "",
          ...(nextFor ? { audience: nextFor } : {}),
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
      description: "List all registered assignment groups (queues/teams/agents).",
      inputSchema: schema({}),
      async handler(): Promise<McpToolResult> {
        const groups = await store.listGroups();
        if (groups.length === 0) {
          return { text: "No assignment groups registered yet." };
        }
        const lines = groups.map((g) => {
          const hook = g.webhookUrl ? ` | webhook: ${g.webhookUrl}` : "";
          const desc = g.description ? ` — ${g.description}` : "";
          return `- ${g.name} (id: ${g.id}, slug: ${g.slug}${hook})${desc}`;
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
        },
        ["name"],
      ),
      async handler(args): Promise<McpToolResult> {
        const group = await store.createGroup({
          name: need(args, "name", 80),
          description: optional(args, "description", 400),
          webhookUrl: optional(args, "webhook_url", 500),
          webhookBearer: optional(args, "webhook_bearer", 500),
        });
        return {
          text: `Created assignment group "${group.name}" (id: ${group.id}, slug: ${group.slug}).`,
          target: group.id,
        };
      },
    },

    // 28. update_group
    {
      name: "update_group",
      description: "Update an existing assignment group's name, description, or webhook settings.",
      inputSchema: schema(
        {
          id: { ...str, description: "Group id, name, or slug." },
          name: str,
          description: str,
          webhook_url: str,
          webhook_bearer: str,
        },
        ["id"],
      ),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const updated = await store.updateGroup(id, {
          ...(args.name !== undefined ? { name: cut(args.name, 80) } : {}),
          ...(args.description !== undefined ? { description: cut(args.description, 400) } : {}),
          ...(args.webhook_url !== undefined ? { webhookUrl: cut(args.webhook_url, 500) } : {}),
          ...(args.webhook_bearer !== undefined ? { webhookBearer: cut(args.webhook_bearer, 500) } : {}),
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
      description: "Delete an assignment group by id, name, or slug.",
      inputSchema: schema({ id: { ...str, description: "Group id, name, or slug." } }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const deleted = await store.deleteGroup(id);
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
      description: "Archive a project by id, name, or slug (notes remain intact).",
      inputSchema: schema({ id: { ...str, description: "Project id, name, or slug." } }, ["id"]),
      async handler(args): Promise<McpToolResult> {
        const id = need(args, "id", 120);
        const archived = await store.archiveProject(id);
        if (!archived) throw new Error(`Active project not found: ${id}`);
        return {
          text: `Archived project "${archived.name}" (id: ${archived.id}).`,
          target: archived.id,
        };
      },
    },
  ];

  return defineToolModule({
    name: "notes",
    version: "0.1.0",
    description: "Collaborative notes, handoffs, assignment groups, projects, and webhooks.",
    tools,
  });
}
