import { randomUUID } from "node:crypto";
import type { DbClient } from "@open-mcp/core";
import { normalizeTags, slugify, todayKey } from "./match.js";
import type {
  AssignmentGroup,
  BoardExportPayload,
  BoardNote,
  ExportedBoardNote,
  NoteHookRecord,
  NoteKind,
  NoteNotice,
  NotePriority,
  NoteStatus,
  ProjectRecord,
} from "./types.js";
import {
  decryptHookBearer,
  dispatchNoteWebhooks,
  encryptHookBearer,
  normalizeHookUrl,
  type WebhookTarget,
} from "./webhooks.js";

type NoteRow = {
  id: string;
  title: string;
  body: string;
  project: string;
  folder: string;
  source: string;
  tags: string;
  kind: string;
  audience: string;
  status: string;
  priority: string;
  claimed_by: string;
  pinned: boolean;
  daily_on: string | Date | null;
  trashed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type ProjectRow = {
  id: string;
  name: string;
  slug: string;
  description: string;
  archived_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type GroupRow = {
  id: string;
  name: string;
  slug: string;
  description: string;
  webhook_url: string;
  webhook_bearer_enc: string;
  created_at: string | Date;
  updated_at: string | Date;
};

type HookRow = {
  id: string;
  environment: string;
  name: string;
  url: string;
  bearer_enc: string;
  updated_at: string | Date;
};

function iso(value: string | Date | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function dateOnly(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
}

export function normalizePriority(value: unknown): NotePriority {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "low" || raw === "high" || raw === "critical") return raw;
  if (raw === "medium" || raw === "moderate" || raw === "3") return "normal";
  if (raw === "1" || raw === "urgent") return "critical";
  if (raw === "2") return "high";
  if (raw === "4" || raw === "5") return "low";
  return "normal";
}

function toNote(row: NoteRow): BoardNote {
  const kind: NoteKind =
    row.kind === "handoff" || row.kind === "task" ? row.kind : "note";
  const status: NoteStatus =
    row.status === "open" || row.status === "claimed" || row.status === "done" ? row.status : "";
  return {
    id: row.id,
    title: row.title ?? "",
    body: row.body ?? "",
    project: row.project ?? "",
    folder: row.folder ?? "",
    source: row.source ?? "",
    tags: normalizeTags(row.tags),
    kind,
    audience: row.audience ?? "",
    status,
    priority: normalizePriority(row.priority),
    claimedBy: row.claimed_by ?? "",
    pinned: Boolean(row.pinned),
    dailyOn: dateOnly(row.daily_on),
    trashedAt: row.trashed_at ? iso(row.trashed_at) : "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? "",
    archivedAt: row.archived_at ? iso(row.archived_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toGroup(row: GroupRow): AssignmentGroup {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? "",
    webhookUrl: row.webhook_url ?? "",
    hasWebhookBearer: Boolean(row.webhook_bearer_enc),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toHook(row: HookRow): NoteHookRecord {
  const env =
    row.environment === "preview" || row.environment === "production" ? row.environment : "all";
  return {
    id: row.id,
    environment: env,
    name: row.name,
    url: row.url,
    hasBearer: Boolean(row.bearer_enc),
    updatedAt: iso(row.updated_at),
  };
}

export interface NotesStoreOptions {
  defaultProject?: string;
  hookSecret?: string;
  globalWebhookUrl?: string;
  environment?: "preview" | "production";
}

export class NotesStore {
  readonly defaultProject: string;
  private readonly hookSecret?: string;
  private readonly globalWebhookUrl: string;
  private readonly environment: "preview" | "production";

  constructor(
    private readonly db: DbClient,
    options: NotesStoreOptions = {},
  ) {
    this.defaultProject = options.defaultProject?.trim() || "Inbox";
    this.hookSecret = options.hookSecret;
    this.globalWebhookUrl = options.globalWebhookUrl?.trim() || process.env.OPEN_MCP_WEBHOOK_URL?.trim() || "";
    this.environment =
      options.environment ??
      (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production"
        ? "production"
        : "preview");
  }

  // ---- Projects ----

  async listProjects(includeArchived = false): Promise<ProjectRecord[]> {
    const sql = includeArchived
      ? "select * from projects order by archived_at nulls first, lower(name) asc"
      : "select * from projects where archived_at is null order by lower(name) asc";
    const res = await this.db.query<ProjectRow>(sql);
    return res.rows.map(toProject);
  }

  async findProject(nameOrSlug: string): Promise<ProjectRecord | null> {
    const trimmed = nameOrSlug.trim();
    if (!trimmed) return null;
    const slug = slugify(trimmed);
    const res = await this.db.query<ProjectRow>(
      "select * from projects where slug = $1 or lower(name) = lower($2) limit 1",
      [slug, trimmed],
    );
    return res.rows[0] ? toProject(res.rows[0]) : null;
  }

  async createProject(input: { name: string; description?: string }): Promise<ProjectRecord> {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Project name is required");
    const slug = slugify(name);
    if (!slug) throw new Error("Project name must contain letters or numbers");
    const description = (input.description ?? "").trim().slice(0, 400);

    const existing = await this.findProject(name);
    if (existing) {
      if (existing.archivedAt) {
        const res = await this.db.query<ProjectRow>(
          "update projects set name = $2, description = $3, archived_at = null, updated_at = now() where id = $1 returning *",
          [existing.id, name, description || existing.description],
        );
        return toProject(res.rows[0]);
      }
      return existing;
    }

    const res = await this.db.query<ProjectRow>(
      `insert into projects (id, name, slug, description)
       values ($1, $2, $3, $4)
       returning *`,
      [randomUUID(), name, slug, description],
    );
    return toProject(res.rows[0]);
  }

  async archiveProject(idOrName: string): Promise<ProjectRecord | null> {
    const trimmed = idOrName.trim();
    if (!trimmed) return null;
    const slug = slugify(trimmed);
    const res = await this.db.query<ProjectRow>(
      `update projects
       set archived_at = now(), updated_at = now()
       where (id = $1 or slug = $2 or lower(name) = lower($1)) and archived_at is null
       returning *`,
      [trimmed, slug],
    );
    return res.rows[0] ? toProject(res.rows[0]) : null;
  }

  async resolveProjectName(raw?: string): Promise<string> {
    const name = (raw ?? "").trim().slice(0, 80);
    if (!name) return this.defaultProject;
    const existing = await this.findProject(name);
    if (existing) return existing.name;
    const created = await this.createProject({ name });
    return created.name;
  }

  // ---- Assignment Groups ----

  async listGroups(): Promise<AssignmentGroup[]> {
    const res = await this.db.query<GroupRow>(
      "select * from assignment_groups order by lower(name) asc",
    );
    return res.rows.map(toGroup);
  }

  async findGroup(idOrNameOrSlug: string): Promise<GroupRow | null> {
    const trimmed = idOrNameOrSlug.trim();
    if (!trimmed) return null;
    const slug = slugify(trimmed);
    const res = await this.db.query<GroupRow>(
      "select * from assignment_groups where id = $1 or slug = $2 or lower(name) = lower($1) limit 1",
      [trimmed, slug],
    );
    return res.rows[0] ?? null;
  }

  async createGroup(input: {
    name: string;
    description?: string;
    webhookUrl?: string;
    webhookBearer?: string;
  }): Promise<AssignmentGroup> {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Group name is required");
    const slug = slugify(name);
    if (!slug) throw new Error("Group name must contain letters or numbers");
    const description = (input.description ?? "").trim().slice(0, 400);

    let webhookUrl = "";
    if (input.webhookUrl?.trim()) {
      const normalized = normalizeHookUrl(input.webhookUrl);
      if (!normalized) throw new Error("Invalid webhook URL (must be https:// or localhost http://)");
      webhookUrl = normalized;
    }
    const webhookBearerEnc = input.webhookBearer?.trim()
      ? encryptHookBearer(input.webhookBearer, this.hookSecret)
      : "";

    const existing = await this.findGroup(name);
    if (existing) {
      throw new Error(`Assignment group "${existing.name}" already exists`);
    }

    const res = await this.db.query<GroupRow>(
      `insert into assignment_groups (id, name, slug, description, webhook_url, webhook_bearer_enc)
       values ($1, $2, $3, $4, $5, $6)
       returning *`,
      [randomUUID(), name, slug, description, webhookUrl, webhookBearerEnc],
    );
    return toGroup(res.rows[0]);
  }

  async updateGroup(
    idOrName: string,
    input: {
      name?: string;
      description?: string;
      webhookUrl?: string | null;
      webhookBearer?: string | null;
    },
  ): Promise<AssignmentGroup> {
    const existing = await this.findGroup(idOrName);
    if (!existing) throw new Error(`Assignment group not found: ${idOrName}`);

    const nextName = input.name !== undefined ? input.name.trim().slice(0, 80) : existing.name;
    if (!nextName) throw new Error("Group name cannot be empty");
    const nextSlug = slugify(nextName);
    if (!nextSlug) throw new Error("Group name must contain letters or numbers");

    const nextDesc =
      input.description !== undefined ? input.description.trim().slice(0, 400) : existing.description;

    let nextUrl = existing.webhook_url;
    if (input.webhookUrl !== undefined) {
      if (!input.webhookUrl || !input.webhookUrl.trim()) {
        nextUrl = "";
      } else {
        const normalized = normalizeHookUrl(input.webhookUrl);
        if (!normalized) throw new Error("Invalid webhook URL (must be https:// or localhost http://)");
        nextUrl = normalized;
      }
    }

    let nextBearerEnc = existing.webhook_bearer_enc;
    if (input.webhookBearer !== undefined) {
      nextBearerEnc = input.webhookBearer && input.webhookBearer.trim()
        ? encryptHookBearer(input.webhookBearer, this.hookSecret)
        : "";
    }

    const res = await this.db.query<GroupRow>(
      `update assignment_groups
       set name = $2, slug = $3, description = $4, webhook_url = $5, webhook_bearer_enc = $6, updated_at = now()
       where id = $1
       returning *`,
      [existing.id, nextName, nextSlug, nextDesc, nextUrl, nextBearerEnc],
    );
    return toGroup(res.rows[0]);
  }

  async deleteGroup(idOrName: string): Promise<AssignmentGroup | null> {
    const existing = await this.findGroup(idOrName);
    if (!existing) return null;
    await this.db.query("delete from assignment_groups where id = $1", [existing.id]);
    return toGroup(existing);
  }

  async resolveGroupName(raw?: string): Promise<string> {
    const name = (raw ?? "").trim().slice(0, 80);
    if (!name) return "";
    const existing = await this.findGroup(name);
    if (existing) return existing.name;
    const created = await this.createGroup({ name });
    return created.name;
  }

  // ---- Global Webhooks ----

  async listHooks(): Promise<NoteHookRecord[]> {
    const res = await this.db.query<HookRow>(
      "select * from note_hooks order by lower(name) asc",
    );
    return res.rows.map(toHook);
  }

  async saveHook(input: {
    id?: string;
    name: string;
    url: string;
    bearer?: string;
    environment?: "preview" | "production" | "all";
  }): Promise<NoteHookRecord> {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Webhook name is required");
    const url = normalizeHookUrl(input.url);
    if (!url) throw new Error("Invalid webhook URL (must be https:// or localhost http://)");
    const environment = input.environment ?? "all";

    if (input.id) {
      const existing = await this.db.query<HookRow>("select * from note_hooks where id = $1", [input.id]);
      const row = existing.rows[0];
      if (!row) throw new Error("Webhook not found");
      const bearerEnc =
        input.bearer !== undefined
          ? input.bearer.trim()
            ? encryptHookBearer(input.bearer, this.hookSecret)
            : ""
          : row.bearer_enc;
      const res = await this.db.query<HookRow>(
        `update note_hooks set name = $2, url = $3, bearer_enc = $4, environment = $5, updated_at = now()
         where id = $1 returning *`,
        [input.id, name, url, bearerEnc, environment],
      );
      return toHook(res.rows[0]);
    }

    const bearerEnc = input.bearer?.trim()
      ? encryptHookBearer(input.bearer, this.hookSecret)
      : "";
    const res = await this.db.query<HookRow>(
      `insert into note_hooks (id, environment, name, url, bearer_enc)
       values ($1, $2, $3, $4, $5)
       returning *`,
      [randomUUID(), environment, name, url, bearerEnc],
    );
    return toHook(res.rows[0]);
  }

  async deleteHook(id: string): Promise<boolean> {
    const res = await this.db.query("delete from note_hooks where id = $1", [id]);
    return res.rowCount > 0;
  }

  async getDecryptedHook(id: string): Promise<{ url: string; bearer: string } | null> {
    const res = await this.db.query<HookRow>("select * from note_hooks where id = $1 limit 1", [id]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      url: row.url,
      bearer: decryptHookBearer(row.bearer_enc, this.hookSecret),
    };
  }

  async notifyNoteChange(notice: NoteNotice): Promise<void> {
    const targets: WebhookTarget[] = [];

    if (this.globalWebhookUrl) {
      targets.push({ url: this.globalWebhookUrl, bearer: "" });
    }

    try {
      const hooks = await this.db.query<HookRow>("select * from note_hooks");
      for (const hook of hooks.rows) {
        if (hook.environment !== "all" && hook.environment !== this.environment) continue;
        try {
          targets.push({
            url: hook.url,
            bearer: decryptHookBearer(hook.bearer_enc, this.hookSecret),
          });
        } catch {
          // Skip hooks with undecryptable secrets
        }
      }

      if (notice.for) {
        const group = await this.findGroup(notice.for);
        if (group?.webhook_url) {
          try {
            targets.push({
              url: group.webhook_url,
              bearer: decryptHookBearer(group.webhook_bearer_enc, this.hookSecret),
            });
          } catch {
            // Skip group webhook with undecryptable secret
          }
        }
      }

      await dispatchNoteWebhooks(notice, targets);
    } catch {
      // Never fail a note write because a webhook failed
    }
  }

  private fireNotice(notice: NoteNotice): void {
    void this.notifyNoteChange(notice);
  }

  // ---- Board Notes ----

  async listAllNotes(includeTrashed = false): Promise<BoardNote[]> {
    const sql = includeTrashed
      ? "select * from board_notes order by pinned desc, updated_at desc"
      : "select * from board_notes where trashed_at is null order by pinned desc, updated_at desc";
    const res = await this.db.query<NoteRow>(sql);
    return res.rows.map(toNote);
  }

  async getNoteById(id: string): Promise<BoardNote | null> {
    const res = await this.db.query<NoteRow>("select * from board_notes where id = $1 limit 1", [id]);
    return res.rows[0] ? toNote(res.rows[0]) : null;
  }

  async createNote(input: {
    id?: string;
    title: string;
    body?: string;
    project?: string;
    folder?: string;
    source?: string;
    tags?: string[];
    kind?: NoteKind;
    audience?: string;
    status?: NoteStatus;
    priority?: NotePriority | string;
    claimedBy?: string;
    pinned?: boolean;
    dailyOn?: string | null;
  }): Promise<BoardNote> {
    const title = input.title.trim().slice(0, 200);
    if (!title) throw new Error("Title is required");
    const body = (input.body ?? "").slice(0, 100_000);
    const project = await this.resolveProjectName(input.project);
    const folder = (input.folder ?? "Notes").trim().slice(0, 80) || "Notes";
    const source = (input.source ?? "").trim().slice(0, 80);
    const tags = normalizeTags(input.tags ?? []);
    const audience = await this.resolveGroupName(input.audience);

    const isHandoff =
      input.kind === "handoff" ||
      folder.toLowerCase() === "handoff" ||
      tags.includes("handoff");
    if (isHandoff && !audience) {
      throw new Error("A handoff requires a 'for' assignment group or assignee.");
    }

    const kind: NoteKind = isHandoff ? "handoff" : input.kind === "task" ? "task" : "note";
    const status: NoteStatus =
      input.status ?? (kind === "note" ? "" : "open");
    const priority = normalizePriority(input.priority);

    const id = input.id?.trim() || randomUUID();
    const res = await this.db.query<NoteRow>(
      `insert into board_notes
         (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by, pinned, daily_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       returning *`,
      [
        id,
        title,
        body,
        project,
        folder,
        source,
        tags.join(","),
        kind,
        audience,
        status,
        priority,
        (input.claimedBy ?? "").trim().slice(0, 80),
        Boolean(input.pinned),
        input.dailyOn || null,
      ],
    );
    const note = toNote(res.rows[0]);
    this.fireNotice({
      id: note.id,
      event: "created",
      title: note.title,
      status: note.status,
      for: note.audience,
      project: note.project,
    });
    return note;
  }

  async updateNote(
    id: string,
    patch: {
      title?: string;
      body?: string;
      project?: string;
      folder?: string;
      tags?: string[];
      audience?: string;
      kind?: NoteKind;
      status?: NoteStatus;
      priority?: NotePriority | string;
      claimedBy?: string;
      pinned?: boolean;
    },
  ): Promise<BoardNote> {
    const existing = await this.getNoteById(id);
    if (!existing) throw new Error(`Note not found: ${id}`);

    const title = patch.title !== undefined ? patch.title.trim().slice(0, 200) : existing.title;
    if (!title) throw new Error("Title cannot be empty");
    const body = patch.body !== undefined ? patch.body.slice(0, 100_000) : existing.body;
    const project = patch.project !== undefined ? await this.resolveProjectName(patch.project) : existing.project;
    const folder = patch.folder !== undefined ? patch.folder.trim().slice(0, 80) || "Notes" : existing.folder;
    const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags;
    const audience = patch.audience !== undefined ? await this.resolveGroupName(patch.audience) : existing.audience;
    const kind = patch.kind ?? existing.kind;
    const status = patch.status !== undefined ? patch.status : existing.status;
    const priority = patch.priority !== undefined ? normalizePriority(patch.priority) : existing.priority;
    const claimedBy = patch.claimedBy !== undefined ? patch.claimedBy.trim().slice(0, 80) : existing.claimedBy;
    const pinned = patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned;

    const res = await this.db.query<NoteRow>(
      `update board_notes
       set title = $2, body = $3, project = $4, folder = $5, tags = $6,
           audience = $7, kind = $8, status = $9, priority = $10, claimed_by = $11, pinned = $12, updated_at = now()
       where id = $1
       returning *`,
      [id, title, body, project, folder, tags.join(","), audience, kind, status, priority, claimedBy, pinned],
    );
    const note = toNote(res.rows[0]);
    this.fireNotice({
      id: note.id,
      event: note.status === "done" ? "done" : "updated",
      title: note.title,
      status: note.status,
      for: note.audience,
      project: note.project,
    });
    return note;
  }

  async appendToNote(id: string, text: string): Promise<BoardNote> {
    const existing = await this.getNoteById(id);
    if (!existing) throw new Error(`Note not found: ${id}`);
    const addition = text.trim();
    if (!addition) throw new Error("Text to append is required");
    const body = existing.body.trim() ? `${existing.body.trimEnd()}\n\n${addition}` : addition;
    return this.updateNote(id, { body });
  }

  async openDailyNote(day?: string, source = ""): Promise<{ note: BoardNote; created: boolean }> {
    const targetDay = day && /^\d{4}-\d{2}-\d{2}$/.test(day.trim()) ? day.trim() : todayKey();
    const res = await this.db.query<NoteRow>(
      "select * from board_notes where daily_on = $1 and trashed_at is null limit 1",
      [targetDay],
    );
    if (res.rows[0]) {
      return { note: toNote(res.rows[0]), created: false };
    }
    const note = await this.createNote({
      title: `Daily Note ${targetDay}`,
      body: `# ${targetDay}\n\n`,
      project: this.defaultProject,
      folder: "Daily",
      source,
      tags: ["daily"],
      kind: "note",
      dailyOn: targetDay,
    });
    return { note, created: true };
  }

  async trashNote(id: string): Promise<BoardNote> {
    const res = await this.db.query<NoteRow>(
      "update board_notes set trashed_at = now(), updated_at = now() where id = $1 returning *",
      [id],
    );
    if (!res.rows[0]) throw new Error(`Note not found: ${id}`);
    return toNote(res.rows[0]);
  }

  async restoreNote(id: string): Promise<BoardNote> {
    const res = await this.db.query<NoteRow>(
      "update board_notes set trashed_at = null, updated_at = now() where id = $1 returning *",
      [id],
    );
    if (!res.rows[0]) throw new Error(`Note not found: ${id}`);
    return toNote(res.rows[0]);
  }

  async exportBoard(): Promise<BoardExportPayload> {
    const notes = await this.listAllNotes(true);
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      notes: notes.map((n): ExportedBoardNote => ({
        id: n.id,
        title: n.title,
        body: n.body,
        project: n.project,
        folder: n.folder,
        source: n.source,
        tags: n.tags,
        kind: n.kind,
        for: n.audience,
        status: n.status,
        priority: n.priority,
        claimedBy: n.claimedBy,
        pinned: n.pinned,
        dailyOn: n.dailyOn || undefined,
        trashedAt: n.trashedAt || undefined,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      })),
    };
  }

  async importBoard(notesInput: Record<string, unknown>[]): Promise<{ imported: number; updated: number; skipped: number }> {
    let imported = 0;
    let updated = 0;
    let skipped = 0;

    for (const raw of notesInput) {
      if (!raw || typeof raw !== "object") {
        skipped++;
        continue;
      }
      const id = String(raw.id ?? "").trim() || randomUUID();
      const title = String(raw.title ?? "").trim().slice(0, 200) || "Untitled";
      const body = String(raw.body ?? "").slice(0, 100_000);
      const projectRaw = String(raw.project ?? "").trim();
      const project = projectRaw ? await this.resolveProjectName(projectRaw) : this.defaultProject;
      const folder = String(raw.folder ?? "Notes").trim().slice(0, 80) || "Notes";
      const source = String(raw.source ?? "").trim().slice(0, 80);
      const tags = normalizeTags(raw.tags ?? []);
      const audienceRaw = String(raw.for ?? raw.audience ?? "").trim();
      const audience = audienceRaw ? await this.resolveGroupName(audienceRaw) : "";
      const kindRaw = String(raw.kind ?? "note").trim();
      const kind: NoteKind = kindRaw === "handoff" || kindRaw === "task" ? kindRaw : "note";
      const statusRaw = String(raw.status ?? "").trim();
      const status: NoteStatus =
        statusRaw === "open" || statusRaw === "claimed" || statusRaw === "done" ? statusRaw : "";
      const priority = normalizePriority(raw.priority);
      const claimedBy = String(raw.claimedBy ?? raw.claimed_by ?? "").trim().slice(0, 80);
      const pinned = Boolean(raw.pinned);
      const dailyOnRaw = String(raw.dailyOn ?? raw.daily_on ?? "").trim();
      const dailyOn = /^\d{4}-\d{2}-\d{2}$/.test(dailyOnRaw) ? dailyOnRaw : null;
      const trashedRaw = String(raw.trashedAt ?? raw.trashed_at ?? "").trim();
      const trashedAt = trashedRaw && !Number.isNaN(Date.parse(trashedRaw)) ? new Date(trashedRaw).toISOString() : null;
      const createdRaw = String(raw.createdAt ?? raw.created_at ?? "").trim();
      const createdAt = createdRaw && !Number.isNaN(Date.parse(createdRaw)) ? new Date(createdRaw).toISOString() : new Date().toISOString();
      const updatedRaw = String(raw.updatedAt ?? raw.updated_at ?? "").trim();
      const updatedAt = updatedRaw && !Number.isNaN(Date.parse(updatedRaw)) ? new Date(updatedRaw).toISOString() : createdAt;

      const existing = await this.getNoteById(id);
      if (existing) {
        if (Date.parse(existing.updatedAt) >= Date.parse(updatedAt)) {
          skipped++;
          continue;
        }
        await this.db.query(
          `update board_notes
           set title = $2, body = $3, project = $4, folder = $5, source = $6, tags = $7,
               kind = $8, audience = $9, status = $10, priority = $11, claimed_by = $12, pinned = $13,
               daily_on = $14, trashed_at = $15, updated_at = $16
           where id = $1`,
          [id, title, body, project, folder, source, tags.join(","), kind, audience, status, priority, claimedBy, pinned, dailyOn, trashedAt, updatedAt],
        );
        updated++;
      } else {
        await this.db.query(
          `insert into board_notes
             (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by, pinned, daily_on, trashed_at, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [id, title, body, project, folder, source, tags.join(","), kind, audience, status, priority, claimedBy, pinned, dailyOn, trashedAt, createdAt, updatedAt],
        );
        imported++;
      }
    }

    return { imported, updated, skipped };
  }
}
