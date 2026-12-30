import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { currentSpaceId, NOT_FOUND, resolveSpaceRef, runAcrossSpaces, runWithSpace, ScopeError, spaceFilterId, type DbClient } from "@open-mcp/core";
import {
  deriveHandleFromName,
  memberMatchesQuery,
  normalizeHandle,
  parseMemberKind,
  deletedMemberSummary,
  parseWatchList,
  parseWebhookEvents,
  serializeWatchList,
  serializeWebhookEvents,
  toActorRef,
  toMemberSummary,
} from "./directory.js";
import { parseActivityKind, parseJsonObject } from "./activity.js";
import {
  globalHookMatchesLabels,
  labelsIntersect,
  parseLabelFilters,
  recordLabels,
  serializeLabelFilters,
  subscriptionMatchesLabels,
} from "./labels.js";
import { normalizeTags, slugify, todayKey } from "./match.js";

function notFoundError(message: string): Error {
  const err = new Error(message) as Error & { code: string };
  err.code = "not_found";
  return err;
}
import { isOverdue, isSlaBreached, parseIsoTimestamp } from "./schedule.js";

function isIanaTimeZone(value: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
import { generateSigningSecret, signingOverlapActive } from "./signing.js";
import type {
  ActivityKind,
  ActorRef,
  AssignmentGroup,
  BoardChange,
  BoardExportPayload,
  BoardNote,
  BoardSettings,
  ChangeEvent,
  ChangeTopic,
  DirectoryMember,
  ExportedBoardNote,
  LinkedRecordRef,
  MemberDeletePreview,
  MemberDeleteResult,
  MemberKind,
  MemberSummary,
  MutationActorInput,
  NoteHookRecord,
  NoteKind,
  NoteNotice,
  NotePriority,
  NoteStatus,
  ProjectRecord,
  RecordActivity,
  RecordLink,
  RecordLinkKind,
  RoutingEvent,
  WebhookDelivery,
  WebhookDeliveryStatus,
  WebhookTargetType,
} from "./types.js";
import { ASSIGNEE_ROUTING_EVENTS, WATCH_ROUTING_EVENTS } from "./types.js";
import {
  backoffWithJitter,
  decryptHookBearer,
  defaultWebhookUrlPolicy,
  encryptHookBearer,
  normalizeHookUrl,
  postWebhookJson,
  resolveWebhookRetryOptions,
  sanitizeWebhookPayload,
  shouldRetryWebhook,
  webhookUrlError,
  type WebhookRetryOptions,
} from "./webhooks.js";
import {
  envAllowsLanHttp,
  envRevokesGrandfatheredLanHttp,
  isGrandfatheredLanHttpUrl,
  type WebhookUrlPolicy,
} from "./webhook-url.js";
import {
  DEFAULT_SPACE_ID,
  DEFAULT_SPACE_SLUG,
  enrichSpacePayload,
  resolvePublicUrl,
  type SpaceRef,
} from "./webhook-space.js";
import { MAX_VERSION, VersionConflictError, VersionRequiredError } from "./versions.js";
import { clampPageLimit, decodePageCursor, encodePageCursor } from "./page-cursor.js";

type NoteRow = {
  id: string;
  space_id?: string | null;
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
  caller_id?: string | null;
  caller_name?: string | null;
  caller_handle?: string | null;
  caller_kind?: string | null;
  assigned_to_id?: string | null;
  watch_list?: string | null;
  group_id?: string | null;
  pinned: boolean;
  daily_on: string | Date | null;
  trashed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  parent_id?: string | null;
  due_at?: string | Date | null;
  sla_at?: string | Date | null;
  due_escalated_at?: string | Date | null;
  sla_escalated_at?: string | Date | null;
  version?: number | string | null;
};

type LinkRow = {
  id: string;
  from_id: string;
  to_id: string;
  kind: string;
  created_at: string | Date;
};

type ProjectRow = {
  id: string;
  name: string;
  slug: string;
  description: string;
  archived_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  version?: number | string | null;
};

type GroupRow = {
  id: string;
  name: string;
  slug: string;
  description: string;
  webhook_url: string;
  webhook_bearer_enc: string;
  webhook_signing_secret_enc?: string;
  webhook_signing_secret_previous_enc?: string;
  webhook_signing_rotated_at?: string | Date | null;
  webhook_enabled?: boolean | null;
  webhook_labels?: string;
  space_id?: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  version?: number | string | null;
};

type HookRow = {
  id: string;
  environment: string;
  name: string;
  url: string;
  bearer_enc: string;
  signing_secret_enc?: string;
  signing_secret_previous_enc?: string;
  signing_rotated_at?: string | Date | null;
  webhook_labels?: string;
  enabled?: boolean | null;
  space_id?: string | null;
  updated_at: string | Date;
  version?: number | string | null;
};

type MemberRow = {
  id: string;
  name: string;
  handle: string;
  kind: string;
  role: string;
  webhook_url: string;
  webhook_secret_encrypted: string;
  webhook_signing_secret_encrypted?: string;
  webhook_signing_secret_previous_encrypted?: string;
  webhook_signing_rotated_at?: string | Date | null;
  webhook_enabled?: boolean | null;
  webhook_labels?: string;
  webhook_events: string;
  space_id?: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  version?: number | string | null;
};

type DeliveryRow = {
  id: string;
  event_id?: string;
  target_type: string;
  target_id: string;
  target_name: string;
  target_url: string;
  event: string;
  record_id: string;
  http_status: number | null;
  latency_ms: number;
  ok: boolean;
  status?: string;
  error_message: string;
  dead_reason?: string;
  attempt_count: number;
  payload_json: string;
  route?: string;
  next_attempt_at?: string | Date | null;
  space_id?: string | null;
  created_at: string | Date;
  last_attempt_at: string | Date;
};

type ChangeRow = {
  seq: number | string;
  record_id: string;
  change_kind: string;
  assigned_to_id: string;
  group_id: string;
  tags: string;
  audience: string;
  title: string;
  status: string;
  trashed: boolean;
  changed_at: string | Date;
};

type ActivityRow = {
  id: string;
  record_id: string;
  kind: string;
  actor_id: string;
  actor_name: string;
  actor_handle: string;
  summary: string;
  body: string;
  metadata_json: string;
  created_at: string | Date;
};

type GroupMemberRow = {
  id: string;
  group_id: string;
  member_id: string;
  created_at: string | Date;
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

function normalizeStatus(value: unknown): NoteStatus {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "open" || raw === "claimed" || raw === "done" || raw === "blocked") return raw;
  if (raw === "in_progress") return "claimed";
  if (raw === "closed" || raw === "resolved") return "done";
  return "";
}

function toMember(row: MemberRow): DirectoryMember {
  return {
    id: row.id,
    name: row.name,
    handle: row.handle,
    kind: parseMemberKind(row.kind),
    role: row.role ?? "",
    webhookUrl: row.webhook_url ?? "",
    hasWebhookSecret: Boolean(row.webhook_secret_encrypted),
    hasWebhookSigningSecret: Boolean(row.webhook_signing_secret_encrypted),
    webhookEnabled: row.webhook_enabled !== false,
    webhookLabels: parseLabelFilters(row.webhook_labels ?? "[]").entries,
    webhookEvents: parseWebhookEvents(row.webhook_events),
    lanHttpGrandfathered: false,
    spaceId: row.space_id || DEFAULT_SPACE_ID,
    version: rowVersion(row.version),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toNote(row: NoteRow, members: Map<string, DirectoryMember> = new Map()): BoardNote {
  const kind: NoteKind =
    row.kind === "handoff" || row.kind === "task" ? row.kind : "note";
  const status = normalizeStatus(row.status);
  const callerId = row.caller_id ?? "";
  const assignedToId = row.assigned_to_id ?? "";
  const watchList = parseWatchList(row.watch_list ?? "[]");
  const liveCaller = members.get(callerId) ?? null;
  const caller = liveCaller
    ? toMemberSummary(liveCaller)
    : callerId
      ? deletedMemberSummary({
          id: callerId,
          name: row.caller_name,
          handle: row.caller_handle,
          kind: row.caller_kind,
        })
      : null;
  const assignedTo = toMemberSummary(members.get(assignedToId) ?? null);
  const watchers = watchList
    .map((id) => toMemberSummary(members.get(id) ?? null))
    .filter((item): item is MemberSummary => Boolean(item));
  return {
    id: row.id,
    spaceId: row.space_id || currentSpaceId(),
    spaceSlug: "",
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
    callerId,
    assignedToId,
    watchList,
    groupId: row.group_id ?? "",
    caller,
    assignedTo,
    watchers,
    pinned: Boolean(row.pinned),
    dailyOn: dateOnly(row.daily_on),
    trashedAt: row.trashed_at ? iso(row.trashed_at) : "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    parentId: row.parent_id ?? "",
    dueAt: row.due_at ? iso(row.due_at) : "",
    slaAt: row.sla_at ? iso(row.sla_at) : "",
    dueEscalatedAt: row.due_escalated_at ? iso(row.due_escalated_at) : "",
    slaEscalatedAt: row.sla_escalated_at ? iso(row.sla_escalated_at) : "",
    version: rowVersion(row.version),
    blockedBy: [],
    blocking: [],
    relatedTo: [],
    subtaskCount: 0,
    openBlockerCount: 0,
  };
}

function toLink(row: LinkRow): RecordLink {
  const kind: RecordLinkKind = row.kind === "related_to" ? "related_to" : "blocked_by";
  return {
    id: row.id,
    fromId: row.from_id,
    toId: row.to_id,
    kind,
    createdAt: iso(row.created_at),
  };
}

function toLinkedRef(note: Pick<BoardNote, "id" | "title" | "status" | "kind">): LinkedRecordRef {
  return { id: note.id, title: note.title, status: note.status, kind: note.kind };
}

function toProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? "",
    archivedAt: row.archived_at ? iso(row.archived_at) : null,
    version: rowVersion(row.version),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toGroup(row: GroupRow, members: MemberSummary[] = []): AssignmentGroup {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? "",
    webhookUrl: row.webhook_url ?? "",
    hasWebhookBearer: Boolean(row.webhook_bearer_enc),
    hasWebhookSigningSecret: Boolean(row.webhook_signing_secret_enc),
    webhookEnabled: row.webhook_enabled !== false,
    webhookLabels: parseLabelFilters(row.webhook_labels ?? "[]").entries,
    lanHttpGrandfathered: false,
    spaceId: row.space_id || DEFAULT_SPACE_ID,
    members,
    version: rowVersion(row.version),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function parseDeliveryStatus(value: unknown, ok: boolean): WebhookDeliveryStatus {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "pending" || raw === "retrying" || raw === "held" || raw === "delivered" || raw === "dead") return raw;
  return ok ? "delivered" : "dead";
}

function toDelivery(row: DeliveryRow): WebhookDelivery {
  const targetType: WebhookTargetType =
    row.target_type === "member" || row.target_type === "group" ? row.target_type : "global";
  const ok = Boolean(row.ok);
  return {
    id: row.id,
    eventId: row.event_id ?? "",
    targetType,
    targetId: row.target_id ?? "",
    targetName: row.target_name ?? "",
    targetUrl: row.target_url ?? "",
    event: row.event ?? "",
    recordId: row.record_id ?? "",
    httpStatus: row.http_status ?? null,
    latencyMs: Number(row.latency_ms ?? 0),
    ok,
    status: parseDeliveryStatus(row.status, ok),
    errorMessage: row.error_message ?? "",
    deadReason: row.dead_reason ?? "",
    attemptCount: Number(row.attempt_count ?? 1),
    payloadJson: row.payload_json ?? "{}",
    route: row.route ?? "",
    nextAttemptAt: row.next_attempt_at ? iso(row.next_attempt_at) : "",
    lanHttpGrandfathered: false,
    spaceId: row.space_id || DEFAULT_SPACE_ID,
    createdAt: iso(row.created_at),
    lastAttemptAt: iso(row.last_attempt_at),
  };
}

function toChange(row: ChangeRow): BoardChange {
  return {
    seq: Number(row.seq),
    recordId: row.record_id,
    changeKind: row.change_kind ?? "updated",
    assignedToId: row.assigned_to_id ?? "",
    groupId: row.group_id ?? "",
    tags: normalizeTags(row.tags),
    audience: row.audience ?? "",
    title: row.title ?? "",
    status: row.status ?? "",
    trashed: Boolean(row.trashed),
    changedAt: iso(row.changed_at),
  };
}

function encodeCursor(seq: number): string {
  return Buffer.from(`v1:${seq}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined): number {
  const raw = String(cursor ?? "").trim();
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Number(raw);
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const match = /^v1:(\d+)$/.exec(decoded);
    if (match) return Number(match[1]);
  } catch {
    // Fall through.
  }
  throw new Error("Invalid changes cursor");
}

function toActivity(row: ActivityRow): RecordActivity {
  return {
    id: row.id,
    recordId: row.record_id,
    kind: parseActivityKind(row.kind),
    actorId: row.actor_id ?? "",
    actorName: row.actor_name ?? "",
    actorHandle: row.actor_handle ?? "",
    summary: row.summary ?? "",
    body: row.body ?? "",
    metadata: parseJsonObject(row.metadata_json),
    createdAt: iso(row.created_at),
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
    hasSigningSecret: Boolean(row.signing_secret_enc),
    webhookLabels: parseLabelFilters(row.webhook_labels ?? "[]").entries,
    lanHttpGrandfathered: false,
    enabled: row.enabled !== false,
    spaceId: row.space_id || DEFAULT_SPACE_ID,
    version: rowVersion(row.version),
    updatedAt: iso(row.updated_at),
  };
}

function recordSnapshot(note: BoardNote): Record<string, unknown> {
  return {
    id: note.id,
    title: note.title,
    status: note.status,
    priority: note.priority,
    kind: note.kind,
    project: note.project,
    caller_id: note.callerId,
    assigned_to_id: note.assignedToId,
    watch_list: note.watchList,
    group_id: note.groupId,
    for: note.audience,
    claimed_by: note.claimedBy,
    parent_id: note.parentId,
    due_at: note.dueAt,
    sla_at: note.slaAt,
  };
}

export interface NotesStoreOptions {
  defaultProject?: string;
  hookSecret?: string;
  revocation?: { stateDir: string; hookKey?: string; mirrorDir?: string };
  globalWebhookUrl?: string;
  environment?: "preview" | "production";
  webhookRetry?: WebhookRetryOptions;
  allowLanHttp?: boolean;
  revokeGrandfatheredLanHttp?: boolean;
  startQueueWorker?: boolean;
  publicUrl?: string;
  onChange?: (event: ChangeEvent) => void;
}

export interface NoteWriteInput extends MutationActorInput {
  id?: string;
  title: string;
  body?: string;
  project?: string;
  folder?: string;
  source?: string;
  tags?: string[];
  kind?: NoteKind;
  audience?: string;
  groupId?: string;
  status?: NoteStatus;
  priority?: NotePriority | string;
  claimedBy?: string;
  callerId?: string;
  caller?: string;
  assignedToId?: string;
  assignedTo?: string;
  watchList?: string[] | string;
  pinned?: boolean;
  dailyOn?: string | null;
  parentId?: string | null;
  dueAt?: string | null;
  slaAt?: string | null;
  blockedBy?: string[];
  relatedTo?: string[];
  scopeGuard?: (next: { project: string; tags: string[]; audience: string }) => void;
}

export interface NotePatchInput extends MutationActorInput {
  title?: string;
  body?: string;
  project?: string;
  folder?: string;
  tags?: string[];
  audience?: string;
  groupId?: string | null;
  kind?: NoteKind;
  status?: NoteStatus | string;
  priority?: NotePriority | string;
  claimedBy?: string;
  callerId?: string | null;
  caller?: string | null;
  assignedToId?: string | null;
  assignedTo?: string | null;
  watchList?: string[] | string;
  pinned?: boolean;
  comment?: string;
  parentId?: string | null;
  dueAt?: string | null;
  slaAt?: string | null;
  blockedBy?: string[];
  relatedTo?: string[];
  expectedVersion?: number;
  scopeGuard?: (next: { project: string; tags: string[]; audience: string }) => void;
}

export function rowVersion(value: unknown): number {
  const parsed = Number(value ?? 1);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export class ImportValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ImportValidationError";
    this.code = code;
  }
}

export class NotesStore {
  readonly defaultProject: string;
  private readonly hookSecret?: string;
  private readonly revocation?: { stateDir: string; hookKey?: string; mirrorDir?: string };
  private readonly globalWebhookUrl: string;
  private readonly environment: "preview" | "production";
  private readonly webhookRetry?: WebhookRetryOptions;
  private readonly allowLanHttpOption?: boolean;
  private readonly revokeGrandfatheredLanHttpOption?: boolean;
  private readonly onChange?: (event: ChangeEvent) => void;
  private pendingNotify: Promise<void> = Promise.resolve();
  private queueTimer: ReturnType<typeof setInterval> | undefined;
  private queueRunning = false;
  private readonly inFlight = new Set<string>();
  private closed = false;
  private settingsCache: BoardSettings | null = null;
  private readonly suppressRecordWebhooks = new AsyncLocalStorage<boolean>();
  private readonly publicUrlOption?: string;
  lastGeneratedSigningSecret = "";
  lastLabelDeleteWarning = "";
  private restoreWebhooksSuppressed = false;
  lastRestoreCompletedSpaces: string[] = [];

  constructor(
    private readonly db: DbClient,
    options: NotesStoreOptions = {},
  ) {
    this.defaultProject = options.defaultProject?.trim() || "Inbox";
    this.hookSecret = options.hookSecret;
    this.revocation = options.revocation;
    this.globalWebhookUrl = options.globalWebhookUrl?.trim() || process.env.OPEN_MCP_WEBHOOK_URL?.trim() || "";
    this.environment =
      options.environment ??
      (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production"
        ? "production"
        : "preview");
    this.webhookRetry = options.webhookRetry;
    this.allowLanHttpOption = options.allowLanHttp;
    this.revokeGrandfatheredLanHttpOption = options.revokeGrandfatheredLanHttp;
    this.publicUrlOption = options.publicUrl;
    this.onChange = options.onChange;
    if (options.startQueueWorker !== false) this.startQueueWorker();
  }

  startQueueWorker(): void {
    if (this.queueTimer || this.closed) return;
    this.queueTimer = setInterval(() => {
      void runAcrossSpaces(() => this.processDueDeliveries()).catch(() => undefined);
    }, 250);
    if (typeof this.queueTimer === "object" && "unref" in this.queueTimer) this.queueTimer.unref();
    void runAcrossSpaces(() => this.processDueDeliveries()).catch(() => undefined);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.queueTimer) {
      clearInterval(this.queueTimer);
      this.queueTimer = undefined;
    }
    await this.pendingNotify.catch(() => undefined);
  }

  emitChange(type: ChangeTopic, recordId?: string): void {
    const spaceId = currentSpaceId();
    this.onChange?.({
      type,
      ...(recordId ? { recordId } : {}),
      spaceId,
      spaceSlug: this.spaceSlugs.get(spaceId) ?? "",
      at: new Date().toISOString(),
    });
    if (!this.spaceSlugs.has(spaceId)) {
      void this.slugForSpace(spaceId);
    }
  }

  private readonly spaceSlugs = new Map<string, string>();

  private spaceId(): string {
    return currentSpaceId();
  }

  private async slugForSpace(spaceId: string): Promise<string> {
    const cached = this.spaceSlugs.get(spaceId);
    if (cached) return cached;
    const space = await resolveSpaceRef(this.db, spaceId);
    const slug = space?.slug ?? "";
    if (slug) this.spaceSlugs.set(spaceId, slug);
    return slug;
  }

  private async attachSpaceFields(notes: BoardNote[]): Promise<BoardNote[]> {
    const ids = [...new Set(notes.map((note) => note.spaceId).filter(Boolean))];
    await Promise.all(ids.map((id) => this.slugForSpace(id)));
    for (const note of notes) {
      if (!note.spaceId) note.spaceId = this.spaceId();
      note.spaceSlug = this.spaceSlugs.get(note.spaceId) ?? "";
    }
    return notes;
  }

  private scopedSpace(): string | null {
    return spaceFilterId();
  }

  private async syncRecordWatchers(recordId: string, watchList: string[]): Promise<void> {
    const space = this.spaceId();
    await this.db.query("delete from record_watchers where space_id = $1 and record_id = $2", [space, recordId]);
    for (const memberId of watchList) {
      if (!(await this.getMemberById(memberId))) continue;
      await this.db.query(
        `insert into record_watchers (space_id, record_id, member_id)
         values ($1, $2, $3)
         on conflict do nothing`,
        [space, recordId, memberId],
      );
    }
  }

  private async urlPolicy(grandfatherStoredLanHttp = false): Promise<WebhookUrlPolicy> {
    const settings = await this.getSettings();
    return defaultWebhookUrlPolicy({
      allowLanHttp: settings.allowLanHttp,
      grandfatherStoredLanHttp: grandfatherStoredLanHttp && !settings.revokeGrandfatheredLanHttp,
      revokeGrandfatheredLanHttp: settings.revokeGrandfatheredLanHttp,
    });
  }

  private async grandfatherPolicy(): Promise<WebhookUrlPolicy> {
    const settings = await this.getSettings();
    return {
      allowLanHttp: settings.allowLanHttp,
      revokeGrandfatheredLanHttp: settings.revokeGrandfatheredLanHttp,
    };
  }

  private async flagMember(member: DirectoryMember): Promise<DirectoryMember> {
    const policy = await this.grandfatherPolicy();
    return { ...member, lanHttpGrandfathered: isGrandfatheredLanHttpUrl(member.webhookUrl, policy) };
  }

  private async flagGroup(group: AssignmentGroup): Promise<AssignmentGroup> {
    const policy = await this.grandfatherPolicy();
    return { ...group, lanHttpGrandfathered: isGrandfatheredLanHttpUrl(group.webhookUrl, policy) };
  }

  private async flagHook(hook: NoteHookRecord): Promise<NoteHookRecord> {
    const policy = await this.grandfatherPolicy();
    return { ...hook, lanHttpGrandfathered: isGrandfatheredLanHttpUrl(hook.url, policy) };
  }

  private async flagDelivery(delivery: WebhookDelivery, liveMemberIds?: Set<string>): Promise<WebhookDelivery> {
    const policy = await this.grandfatherPolicy();
    let targetName = delivery.targetName;
    if (delivery.targetType === "member" && delivery.targetId) {
      const live = liveMemberIds
        ? liveMemberIds.has(delivery.targetId)
        : Boolean(await this.getMemberById(delivery.targetId));
      if (!live && !targetName.includes("(deleted member)")) {
        targetName = `${targetName || "Member"} (deleted member)`;
      }
    }
    return {
      ...delivery,
      targetName,
      lanHttpGrandfathered: isGrandfatheredLanHttpUrl(delivery.targetUrl, policy),
    };
  }

  private async normalizeTargetUrl(raw: string): Promise<string> {
    const policy = await this.urlPolicy(false);
    const normalized = normalizeHookUrl(raw, policy);
    if (!normalized) throw new Error(webhookUrlError(policy));
    return normalized;
  }

  private resolveSigningSecretOnCreate(input: {
    webhookUrl: string;
    generateSigningSecret?: boolean;
    webhookSigningSecret?: string;
  }): string {
    if (input.generateSigningSecret) return generateSigningSecret();
    if (input.webhookSigningSecret !== undefined) return input.webhookSigningSecret.trim();
    if (input.webhookUrl.trim()) return generateSigningSecret();
    return "";
  }

  private async resolveSpace(spaceId?: string | null): Promise<SpaceRef> {
    const id = (spaceId || DEFAULT_SPACE_ID).trim() || DEFAULT_SPACE_ID;
    try {
      const res = await this.db.query<{ id: string; slug: string }>(
        "select id, slug from spaces where id = $1 or slug = $1 limit 1",
        [id],
      );
      if (res.rows[0]) return { id: res.rows[0].id, slug: res.rows[0].slug };
    } catch {
      // Spaces table is owned by PR 2. Until it lands, Board has the default Space only.
    }
    if (id === DEFAULT_SPACE_ID || id === DEFAULT_SPACE_SLUG) {
      return { id: DEFAULT_SPACE_ID, slug: DEFAULT_SPACE_SLUG };
    }
    return { id, slug: id };
  }

  private recordWebhooksSuppressed(): boolean {
    return this.restoreWebhooksSuppressed || this.suppressRecordWebhooks.getStore() === true;
  }

  private async confineHookPayload(
    payload: unknown,
    spaceId: string,
    recordId: string,
    targetType: WebhookTargetType,
    targetId: string,
    route?: string,
  ): Promise<unknown> {
    const notes = await this.db.query<{ id: string; space_id: string | null; tags: string; audience: string }>(
      "select id, space_id, tags, audience from board_notes",
    );
    const byId = new Map(notes.rows.map((row) => [row.id, row]));
    const inSpace = (id: string) => {
      const row = byId.get(id);
      if (!row) return true;
      return (row.space_id || DEFAULT_SPACE_ID) === spaceId;
    };
    const matchesFilter = async (id: string) => {
      const row = byId.get(id);
      if (!row) return true;
      if (!inSpace(id)) return false;
      const labels = recordLabels({
        tags: String(row.tags ?? "").split(",").map((item) => item.trim()).filter(Boolean),
        audience: row.audience ?? "",
      });
      if (targetType === "global" && targetId && targetId !== "env") {
        const hook = await this.db.query<{ webhook_labels: string | null }>(
          "select webhook_labels from note_hooks where id = $1 limit 1",
          [targetId],
        );
        return globalHookMatchesLabels(hook.rows[0]?.webhook_labels ?? "[]", labels);
      }
      if ((targetType === "member" || targetType === "group") && route === "label") {
        if (targetType === "member") {
          const member = await this.db.query<{ webhook_labels: string | null }>(
            "select webhook_labels from directory_members where id = $1 limit 1",
            [targetId],
          );
          return subscriptionMatchesLabels(member.rows[0]?.webhook_labels ?? "[]", labels);
        }
        const group = await this.db.query<{ webhook_labels: string | null }>(
          "select webhook_labels from assignment_groups where id = $1 limit 1",
          [targetId],
        );
        return subscriptionMatchesLabels(group.rows[0]?.webhook_labels ?? "[]", labels);
      }
      return true;
    };
    const allowed = async (id: string) => inSpace(id) && (await matchesFilter(id));
    const walk = async (value: unknown): Promise<unknown> => {
      if (Array.isArray(value)) {
        const next = [];
        for (const item of value) {
          if (item && typeof item === "object" && !Array.isArray(item) && typeof (item as { id?: unknown }).id === "string") {
            if (!(await allowed(String((item as { id: string }).id)))) continue;
          }
          next.push(await walk(item));
        }
        return next;
      }
      if (!value || typeof value !== "object") return value;
      const source = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(source)) {
        if ((key === "parent_id" || key === "parentId") && typeof nested === "string" && nested && !(await allowed(nested))) {
          out[key] = "";
          continue;
        }
        if ((key === "record" || key === "note") && nested && typeof nested === "object") {
          const nestedId = String((nested as { id?: unknown }).id ?? "");
          if (nestedId && !(await allowed(nestedId))) {
            out[key] = { id: nestedId };
            delete out.comment;
            delete out.changes;
            delete out.tags;
            continue;
          }
        }
        out[key] = await walk(nested);
      }
      if (typeof out.id === "string" && typeof out.title === "string" && !(await allowed(out.id))) {
        return { id: out.id };
      }
      return out;
    };
    if (recordId && !(await allowed(recordId)) && payload && typeof payload === "object") {
      const stripped = (await walk(payload)) as Record<string, unknown>;
      if (stripped && typeof stripped === "object") {
        delete stripped.record;
        delete stripped.title;
        delete stripped.body;
        delete stripped.comment;
        delete stripped.changes;
        delete stripped.tags;
      }
      return stripped;
    }
    return walk(payload);
  }

  private async recordSpaceId(recordId: string): Promise<string | null> {
    if (!recordId) return null;
    try {
      const res = await this.db.query<{ space_id: string | null }>(
        "select space_id from board_notes where id = $1 limit 1",
        [recordId],
      );
      return res.rows[0]?.space_id || null;
    } catch {
      return null;
    }
  }

  private async destinationSpaceId(delivery: WebhookDelivery): Promise<string | null> {
    if (delivery.targetType === "member" && delivery.targetId) {
      const res = await this.db.query<{ space_id: string | null }>(
        "select space_id from directory_members where id = $1 limit 1",
        [delivery.targetId],
      );
      return res.rows[0] ? res.rows[0].space_id || DEFAULT_SPACE_ID : null;
    }
    if (delivery.targetType === "group" && delivery.targetId) {
      const res = await this.db.query<{ space_id: string | null }>(
        "select space_id from assignment_groups where id = $1 limit 1",
        [delivery.targetId],
      );
      return res.rows[0] ? res.rows[0].space_id || DEFAULT_SPACE_ID : null;
    }
    if (delivery.targetType === "global" && delivery.targetId && delivery.targetId !== "env") {
      const res = await this.db.query<{ space_id: string | null }>(
        "select space_id from note_hooks where id = $1 limit 1",
        [delivery.targetId],
      );
      return res.rows[0] ? res.rows[0].space_id || DEFAULT_SPACE_ID : null;
    }
    return DEFAULT_SPACE_ID;
  }

  async cancelQueuedDeliveries(
    targetType: WebhookTargetType,
    targetId: string,
    reason: string,
  ): Promise<number> {
    const res = await this.db.query(
      `update webhook_deliveries
          set status = 'dead',
              dead_reason = $3,
              next_attempt_at = null,
              ok = false,
              error_message = case when coalesce(error_message, '') = '' then $3 else error_message end
        where target_type = $1
          and target_id = $2
          and status in ('pending', 'retrying')`,
      [targetType, targetId, reason],
    );
    return res.rowCount;
  }

  /**
   * Mark queued deliveries in one Space dead. Call this before a Space delete or
   * Board reset removes that Space's hooks, so the worker does not send them.
   */
  async cancelSpaceDeliveries(spaceId: string, reason = "space_deleted"): Promise<number> {
    const res = await this.db.query(
      `update webhook_deliveries
          set status = 'dead',
              dead_reason = $2,
              next_attempt_at = null,
              ok = false,
              error_message = case when coalesce(error_message, '') = '' then $2 else error_message end
        where space_id = $1
          and status in ('pending', 'retrying')`,
      [spaceId, reason],
    );
    return res.rowCount;
  }

  async emitSpaceCompletion(
    event: "import.completed" | "restore.completed",
    spaceId = DEFAULT_SPACE_ID,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const space = await this.resolveSpace(spaceId);
    const eventId = randomUUID();
    const payload = {
      event,
      timestamp: new Date().toISOString(),
      ...extra,
    };
    const enqueue = async (input: {
      url: string;
      targetType: WebhookTargetType;
      targetId: string;
      targetName: string;
    }) => {
      if (!input.url) return;
      const deliveryId = await this.beginDelivery({
        targetType: input.targetType,
        targetId: input.targetId,
        targetName: input.targetName,
        targetUrl: input.url,
        event,
        recordId: "",
        payload,
        eventId,
        route: "global",
        spaceId: space.id,
      });
      await this.processDelivery(deliveryId);
    };
    if (this.globalWebhookUrl && space.id === DEFAULT_SPACE_ID) {
      await enqueue({
        url: this.globalWebhookUrl,
        targetType: "global",
        targetId: "env",
        targetName: "OPEN_MCP_WEBHOOK_URL",
      });
    }
    let hooks: { rows: HookRow[] };
    try {
      hooks = await this.db.query<HookRow>("select * from note_hooks");
    } catch {
      return;
    }
    for (const hook of hooks.rows) {
      if (hook.enabled === false) continue;
      if ((hook.space_id || DEFAULT_SPACE_ID) !== space.id) continue;
      if (hook.environment !== "all" && hook.environment !== this.environment) continue;
      const filters = parseLabelFilters(hook.webhook_labels ?? "[]");
      if (filters.include.length > 0) continue;
      await enqueue({ url: hook.url, targetType: "global", targetId: hook.id, targetName: hook.name });
    }
  }

  async afterBackupRestore(spaceId?: string): Promise<void> {
    if (spaceId?.trim()) {
      if (this.lastRestoreCompletedSpaces.includes(spaceId)) return;
      this.lastRestoreCompletedSpaces.push(spaceId);
      await this.emitSpaceCompletion("restore.completed", spaceId);
      return;
    }
    let spaces: { id: string }[] = [];
    try {
      const res = await this.db.query<{ id: string }>("select id from spaces order by id asc");
      spaces = res.rows;
    } catch {
      spaces = [];
    }
    if (spaces.length === 0) {
      if (!this.lastRestoreCompletedSpaces.includes(DEFAULT_SPACE_ID)) {
        this.lastRestoreCompletedSpaces.push(DEFAULT_SPACE_ID);
        await this.emitSpaceCompletion("restore.completed", DEFAULT_SPACE_ID);
      }
      return;
    }
    for (const space of spaces) {
      if (this.lastRestoreCompletedSpaces.includes(space.id)) continue;
      this.lastRestoreCompletedSpaces.push(space.id);
      await this.emitSpaceCompletion("restore.completed", space.id);
    }
  }

  /**
   * Disable member, group, and global hooks in one Space when a deleted label was
   * their last include or exclude filter. Call this from the Space-scoped deleteLabel.
   */
  async disableHooksLosingLastLabelFilter(
    spaceId: string,
    labelName: string,
  ): Promise<{ disabledHooks: string[]; warning: string }> {
    const label = labelName.trim().toLowerCase();
    const space = spaceId.trim() || DEFAULT_SPACE_ID;
    const disabledHooks: string[] = [];
    if (!label) return { disabledHooks, warning: "" };

    const disableIfLast = async (
      filtersRaw: string,
      disable: () => Promise<void>,
      rewrite: (entries: string[]) => Promise<void>,
      id: string,
    ) => {
      const parsed = parseLabelFilters(filtersRaw);
      const hadInclude = parsed.include.includes(label);
      const hadExclude = parsed.exclude.includes(label);
      if (!hadInclude && !hadExclude) return;
      const next = parsed.entries.filter((entry) => entry !== label && entry !== `-${label}`);
      await rewrite(next);
      const remaining = parseLabelFilters(next);
      const lastInclude = hadInclude && remaining.include.length === 0 && parsed.include.length === 1;
      const lastExclude = hadExclude && remaining.exclude.length === 0 && parsed.exclude.length === 1;
      if (lastInclude || lastExclude) {
        await disable();
        disabledHooks.push(id);
      }
    };

    const members = await this.db.query<MemberRow>("select * from directory_members where space_id = $1", [space]);
    for (const member of members.rows) {
      await disableIfLast(
        member.webhook_labels ?? "[]",
        async () => {
          await this.db.query(
            "update directory_members set webhook_enabled = false, updated_at = now() where id = $1 and space_id = $2",
            [member.id, space],
          );
          await this.cancelQueuedDeliveries("member", member.id, "hook_disabled");
        },
        async (entries) => {
          await this.db.query("update directory_members set webhook_labels = $2, updated_at = now() where id = $1 and space_id = $3", [
            member.id,
            JSON.stringify(entries),
            space,
          ]);
        },
        member.id,
      );
    }
    const groups = await this.db.query<GroupRow>("select * from assignment_groups where space_id = $1", [space]);
    for (const group of groups.rows) {
      await disableIfLast(
        group.webhook_labels ?? "[]",
        async () => {
          await this.db.query(
            "update assignment_groups set webhook_enabled = false, updated_at = now() where id = $1 and space_id = $2",
            [group.id, space],
          );
          await this.cancelQueuedDeliveries("group", group.id, "hook_disabled");
        },
        async (entries) => {
          await this.db.query("update assignment_groups set webhook_labels = $2, updated_at = now() where id = $1 and space_id = $3", [
            group.id,
            JSON.stringify(entries),
            space,
          ]);
        },
        group.id,
      );
    }
    const hooks = await this.db.query<HookRow>("select * from note_hooks where space_id = $1", [space]);
    for (const hook of hooks.rows) {
      await disableIfLast(
        hook.webhook_labels ?? "[]",
        async () => {
          await runWithSpace(space, () => this.disableHook(hook.id));
        },
        async (entries) => {
          await this.db.query("update note_hooks set webhook_labels = $2, updated_at = now() where id = $1 and space_id = $3", [
            hook.id,
            JSON.stringify(entries),
            space,
          ]);
        },
        hook.id,
      );
    }

    const warning = disabledHooks.length
      ? `Deleted label ${label}. ${disabledHooks.length} hook${disabledHooks.length === 1 ? "" : "s"} turned off because this was the last include or exclude filter.`
      : "";
    return { disabledHooks, warning };
  }

  private async retryOptions(): Promise<Required<WebhookRetryOptions>> {
    const settings = await this.getSettings();
    return resolveWebhookRetryOptions({
      maxAttempts: this.webhookRetry?.maxAttempts ?? settings.webhookMaxAttempts,
      retryBaseMs: this.webhookRetry?.retryBaseMs ?? settings.webhookRetryMs,
      maxAgeMs: this.webhookRetry?.maxAgeMs ?? settings.webhookMaxAgeMs,
    });
  }

  private async memberMap(): Promise<Map<string, DirectoryMember>> {
    const members = await this.listMembers();
    return new Map(members.map((member) => [member.id, member]));
  }

  private async hydrate(row: NoteRow): Promise<BoardNote> {
    const [note] = await this.attachSpaceFields(await this.attachGraph([toNote(row, await this.memberMap())]));
    return note;
  }

  private async hydrateMany(rows: NoteRow[]): Promise<BoardNote[]> {
    const members = await this.memberMap();
    return this.attachSpaceFields(await this.attachGraph(rows.map((row) => toNote(row, members))));
  }

  private async attachGraph(notes: BoardNote[]): Promise<BoardNote[]> {
    if (notes.length === 0) return notes;
    const space = this.scopedSpace();
    const [links, children] = await Promise.all([
      space
        ? this.db.query<LinkRow>("select * from record_links where space_id = $1", [space])
        : this.db.query<LinkRow>("select * from record_links"),
      space
        ? this.db.query<{ parent_id: string; count: string | number }>(
            "select parent_id, count(*) as count from board_notes where space_id = $1 and parent_id is not null and parent_id <> '' and trashed_at is null group by parent_id",
            [space],
          )
        : this.db.query<{ parent_id: string; count: string | number }>(
            "select parent_id, count(*) as count from board_notes where parent_id is not null and parent_id <> '' and trashed_at is null group by parent_id",
          ),
    ]);
    const byId = new Map(notes.map((note) => [note.id, note]));
    const missingIds = new Set<string>();
    for (const row of links.rows) {
      if (!byId.has(row.from_id)) missingIds.add(row.from_id);
      if (!byId.has(row.to_id)) missingIds.add(row.to_id);
    }
    if (missingIds.size > 0) {
      const extra = space
        ? await this.db.query<NoteRow>(
            `select * from board_notes where space_id = $1 and id in (${[...missingIds].map((_, i) => `$${i + 2}`).join(", ")})`,
            [space, ...missingIds],
          )
        : await this.db.query<NoteRow>(
            `select * from board_notes where id in (${[...missingIds].map((_, i) => `$${i + 1}`).join(", ")})`,
            [...missingIds],
          );
      const members = await this.memberMap();
      for (const row of extra.rows) byId.set(row.id, toNote(row, members));
    }
    const childCounts = new Map(children.rows.map((row) => [row.parent_id, Number(row.count)]));
    for (const note of notes) {
      note.blockedBy = [];
      note.blocking = [];
      note.relatedTo = [];
      note.subtaskCount = childCounts.get(note.id) ?? 0;
    }
    for (const row of links.rows) {
      const from = byId.get(row.from_id);
      const to = byId.get(row.to_id);
      if (!from || !to) continue;
      if (row.kind === "related_to") {
        if (notes.includes(from) && !from.relatedTo.some((item) => item.id === to.id)) from.relatedTo.push(toLinkedRef(to));
        if (notes.includes(to) && !to.relatedTo.some((item) => item.id === from.id)) to.relatedTo.push(toLinkedRef(from));
      } else {
        if (notes.includes(from)) from.blockedBy.push(toLinkedRef(to));
        if (notes.includes(to)) to.blocking.push(toLinkedRef(from));
      }
    }
    for (const note of notes) {
      note.openBlockerCount = note.blockedBy.filter((item) => item.status !== "done").length;
    }
    return notes;
  }

  // ---- Directory ----

  async listMembers(): Promise<DirectoryMember[]> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<MemberRow>(
          "select * from directory_members where space_id = $1 order by kind desc, lower(name) asc",
          [space],
        )
      : await this.db.query<MemberRow>(
          "select * from directory_members order by kind desc, lower(name) asc",
        );
    return Promise.all(res.rows.map((row) => this.flagMember(toMember(row))));
  }

  async getMemberById(id: string): Promise<DirectoryMember | null> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<MemberRow>("select * from directory_members where id = $1 and space_id = $2 limit 1", [id, space])
      : await this.db.query<MemberRow>("select * from directory_members where id = $1 limit 1", [id]);
    return res.rows[0] ? this.flagMember(toMember(res.rows[0])) : null;
  }

  async findMember(idOrHandleOrName: string): Promise<DirectoryMember | null> {
    const trimmed = idOrHandleOrName.trim();
    if (!trimmed) return null;
    const handle = normalizeHandle(trimmed);
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<MemberRow>(
          `select * from directory_members
           where space_id = $3 and (id = $1 or lower(handle) = lower($2) or lower(name) = lower($1))
           limit 1`,
          [trimmed, handle || trimmed, space],
        )
      : await this.db.query<MemberRow>(
          `select * from directory_members
           where id = $1 or lower(handle) = lower($2) or lower(name) = lower($1)
           limit 1`,
          [trimmed, handle || trimmed],
        );
    if (res.rows[0]) return this.flagMember(toMember(res.rows[0]));
    const members = await this.listMembers();
    return members.find((member) => memberMatchesQuery(member, trimmed)) ?? null;
  }

  async memberExistsAnywhere(raw: string): Promise<boolean> {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const handle = normalizeHandle(trimmed);
    const res = await this.db.query<{ id: string }>(
      `select id from directory_members
        where id = $1 or lower(handle) = lower($2) or lower(name) = lower($1)
        limit 1`,
      [trimmed, handle || trimmed],
    );
    return Boolean(res.rows[0]);
  }

  async resolveMemberId(raw?: string | null): Promise<string> {
    const value = (raw ?? "").trim();
    if (!value) return "";
    const member = await this.findMember(value);
    return member?.id ?? "";
  }

  async resolveActor(input: MutationActorInput & { source?: string } = {}): Promise<ActorRef | null> {
    const candidates = [input.actorId, input.actorHandle, input.actor, input.source]
      .map((value) => (value ?? "").trim())
      .filter(Boolean);
    for (const candidate of candidates) {
      const member = await this.findMember(candidate);
      if (member) return toActorRef(member);
    }
    const fallback = (input.actor || input.actorHandle || input.source || "").trim();
    return toActorRef(null, fallback);
  }

  async createMember(input: {
    name: string;
    handle?: string;
    kind?: MemberKind | string;
    role?: string;
    webhookUrl?: string;
    webhookSecret?: string;
    webhookSigningSecret?: string;
    generateSigningSecret?: boolean;
    webhookLabels?: string[] | string;
    webhookEvents?: string[] | string;
    upsert?: boolean;
    expectedVersion?: number;
    internal?: boolean;
  }): Promise<DirectoryMember> {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Member name is required");
    const handle = normalizeHandle(input.handle?.trim() || deriveHandleFromName(name));
    if (!handle) throw new Error("Member handle must contain letters or numbers");
    const kind = parseMemberKind(input.kind);
    const role = (input.role ?? "").trim().slice(0, 80);

    let webhookUrl = "";
    if (input.webhookUrl?.trim()) {
      webhookUrl = await this.normalizeTargetUrl(input.webhookUrl);
    }
    const secretEnc = input.webhookSecret?.trim()
      ? encryptHookBearer(input.webhookSecret, this.hookSecret)
      : "";
    const signingPlain = this.resolveSigningSecretOnCreate({
      webhookUrl,
      generateSigningSecret: input.generateSigningSecret,
      webhookSigningSecret: input.webhookSigningSecret,
    });
    const signingEnc = signingPlain ? encryptHookBearer(signingPlain, this.hookSecret) : "";
    const labels = serializeLabelFilters(input.webhookLabels ?? [], { strict: true });
    const events = serializeWebhookEvents(
      input.webhookEvents !== undefined ? parseWebhookEvents(input.webhookEvents) : undefined,
    );

    const existing = await this.findMember(handle);
    if (existing) {
      if (!input.upsert) throw new Error(`Directory member "${existing.handle}" already exists`);
      if (!input.internal && input.expectedVersion == null) throw new VersionRequiredError();
      return this.updateMember(existing.id, {
        name,
        handle,
        kind,
        role,
        webhookUrl: input.webhookUrl !== undefined ? webhookUrl : undefined,
        webhookSecret: input.webhookSecret,
        webhookSigningSecret: input.webhookSigningSecret,
        generateSigningSecret: input.generateSigningSecret,
        webhookLabels: input.webhookLabels,
        webhookEvents: input.webhookEvents,
        expectedVersion: input.expectedVersion,
      });
    }

    const res = await this.db.query<MemberRow>(
      `insert into directory_members
         (id, name, handle, kind, role, webhook_url, webhook_secret_encrypted, webhook_signing_secret_encrypted, webhook_labels, webhook_events, space_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       returning *`,
      [randomUUID(), name, handle, kind, role, webhookUrl, secretEnc, signingEnc, labels, events, this.spaceId()],
    );
    const member = await this.flagMember(toMember(res.rows[0]));
    this.emitChange("directory", member.id);
    if (signingPlain) this.lastGeneratedSigningSecret = signingPlain;
    return member;
  }

  async updateMember(
    idOrHandle: string,
    input: {
      name?: string;
      handle?: string;
      kind?: MemberKind | string;
      role?: string;
      webhookUrl?: string | null;
      webhookSecret?: string | null;
      webhookSigningSecret?: string | null;
      generateSigningSecret?: boolean;
      webhookEnabled?: boolean;
      webhookLabels?: string[] | string;
      webhookEvents?: string[] | string;
      expectedVersion?: number;
    },
  ): Promise<DirectoryMember> {
    const space = this.scopedSpace();
    const existingRow = space
      ? await this.db.query<MemberRow>(
          `select * from directory_members
           where space_id = $3 and (id = $1 or lower(handle) = lower($2) or lower(name) = lower($1))
           limit 1`,
          [idOrHandle.trim(), normalizeHandle(idOrHandle), space],
        )
      : await this.db.query<MemberRow>(
          `select * from directory_members
           where id = $1 or lower(handle) = lower($2) or lower(name) = lower($1)
           limit 1`,
          [idOrHandle.trim(), normalizeHandle(idOrHandle)],
        );
    const existing = existingRow.rows[0];
    if (!existing) throw notFoundError(`Directory member not found: ${idOrHandle}`);

    const nextName = input.name !== undefined ? input.name.trim().slice(0, 80) : existing.name;
    if (!nextName) throw new Error("Member name cannot be empty");
    const nextHandle = input.handle !== undefined
      ? normalizeHandle(input.handle)
      : existing.handle;
    if (!nextHandle) throw new Error("Member handle must contain letters or numbers");
    if (nextHandle !== existing.handle) {
      const clash = await this.findMember(nextHandle);
      if (clash && clash.id !== existing.id) {
        throw new Error(`Directory member "${nextHandle}" already exists`);
      }
    }
    const nextKind = input.kind !== undefined ? parseMemberKind(input.kind) : parseMemberKind(existing.kind);
    const nextRole = input.role !== undefined ? input.role.trim().slice(0, 80) : existing.role;

    let nextUrl = existing.webhook_url;
    if (input.webhookUrl !== undefined) {
      if (!input.webhookUrl || !String(input.webhookUrl).trim()) {
        nextUrl = "";
      } else {
        nextUrl = await this.normalizeTargetUrl(String(input.webhookUrl));
      }
    }

    let nextSecret = existing.webhook_secret_encrypted;
    if (input.webhookSecret !== undefined) {
      nextSecret = input.webhookSecret && String(input.webhookSecret).trim()
        ? encryptHookBearer(String(input.webhookSecret), this.hookSecret)
        : "";
    }

    let nextSigning = existing.webhook_signing_secret_encrypted ?? "";
    let nextPrevious = existing.webhook_signing_secret_previous_encrypted ?? "";
    let nextRotatedAt = existing.webhook_signing_rotated_at ?? null;
    let generated = "";
    if (input.generateSigningSecret) {
      generated = generateSigningSecret();
      if (nextSigning) {
        nextPrevious = nextSigning;
        nextRotatedAt = new Date().toISOString();
      }
      nextSigning = encryptHookBearer(generated, this.hookSecret);
    } else if (input.webhookSigningSecret !== undefined) {
      nextSigning = input.webhookSigningSecret && String(input.webhookSigningSecret).trim()
        ? encryptHookBearer(String(input.webhookSigningSecret), this.hookSecret)
        : "";
      nextPrevious = "";
      nextRotatedAt = null;
    } else if (!existing.webhook_url && nextUrl && !nextSigning) {
      generated = generateSigningSecret();
      nextSigning = encryptHookBearer(generated, this.hookSecret);
    }

    const nextLabels = input.webhookLabels !== undefined
      ? serializeLabelFilters(input.webhookLabels, { strict: true })
      : existing.webhook_labels ?? "[]";

    const nextEvents = input.webhookEvents !== undefined
      ? serializeWebhookEvents(parseWebhookEvents(input.webhookEvents))
      : existing.webhook_events;

    const urlAdded = !existing.webhook_url && Boolean(nextUrl);
    const nextEnabled =
      input.webhookEnabled !== undefined
        ? Boolean(input.webhookEnabled)
        : !nextUrl
          ? false
          : urlAdded
            ? true
            : existing.webhook_enabled !== false;
    const res = await this.db.query<MemberRow>(
      `update directory_members
       set name = $2, handle = $3, kind = $4, role = $5, webhook_url = $6,
           webhook_secret_encrypted = $7, webhook_signing_secret_encrypted = $8,
           webhook_labels = $9, webhook_events = $10, webhook_enabled = $11,
           webhook_signing_secret_previous_encrypted = $12, webhook_signing_rotated_at = $13,
           updated_at = now(),
           version = version + 1
       where id = $1
         and space_id = $14
         and version < 2147483647
         and ($15::int is null or version = $15)
       returning *`,
      [
        existing.id,
        nextName,
        nextHandle,
        nextKind,
        nextRole,
        nextUrl,
        nextSecret,
        nextSigning,
        nextLabels,
        nextEvents,
        nextEnabled,
        nextPrevious,
        nextRotatedAt,
        this.spaceId(),
        input.expectedVersion ?? null,
      ],
    );
    if (!res.rows[0]) {
      const current = await this.findMember(existing.id);
      if (!current) throw notFoundError(`Directory member not found: ${idOrHandle}`);
      throw new VersionConflictError(current, current.version);
    }
    if (generated) this.lastGeneratedSigningSecret = generated;
    const member = await this.flagMember(toMember(res.rows[0]));
    if (!member.webhookUrl || !member.webhookEnabled) {
      await this.cancelQueuedDeliveries("member", member.id, member.webhookUrl ? "hook_disabled" : "hook_deleted");
    }
    this.emitChange("directory", member.id);
    return member;
  }

  async previewDeleteMember(idOrHandle: string): Promise<MemberDeletePreview | null> {
    const existing = await this.findMember(idOrHandle);
    if (!existing) return null;
    return this.collectDeletePreview(existing);
  }

  private async memberNameIsUnique(member: DirectoryMember): Promise<boolean> {
    const res = await this.db.query<{ count: string | number }>(
      "select count(*)::int as count from directory_members where lower(name) = lower($1) and space_id = $2",
      [member.name, this.spaceId()],
    );
    return Number(res.rows[0]?.count ?? 0) === 1;
  }

  async deleteMember(
    idOrHandle: string,
    options: { revokeKeys?: boolean; actor?: MutationActorInput; expectedVersion?: number } = {},
  ): Promise<MemberDeleteResult | null> {
    const existing = await this.findMember(idOrHandle);
    if (!existing) return null;
    if (options.expectedVersion == null) throw new VersionRequiredError();
    const revokeKeys = options.revokeKeys !== false;
    const actor = await this.resolveActor(options.actor ?? {});
    const preview = await this.collectDeletePreview(existing);

    const nameIsUnique = await this.memberNameIsUnique(existing);
    const assigned = await this.db.query<{ id: string }>(
      `select id from board_notes
        where space_id = $5
          and (assigned_to_id = $1
           or claimed_by = $2
           or ($3::boolean and claimed_by = $4))`,
      [existing.id, existing.handle, nameIsUnique, existing.name, this.spaceId()],
    );
    const watched = await this.db.query<{ id: string; watch_list: string }>(
      "select id, watch_list from board_notes where space_id = $2 and watch_list like $1",
      [`%${existing.id}%`, this.spaceId()],
    );

    let revokedKeys: { id: string; tokenHash: string }[] = [];
    const deleted = await this.db.withTransaction(async (tx) => {
      const locked = await tx.query<{ id: string }>(
        "select id from directory_members where id = $1 and space_id = $2 and version = $3 for update",
        [existing.id, this.spaceId(), options.expectedVersion],
      );
      if (!locked.rows[0]) return false;
      await tx.query(
        `update board_notes
            set caller_name = $2, caller_handle = $3, caller_kind = $4
          where caller_id = $1 and space_id = $5`,
        [existing.id, existing.name, existing.handle, existing.kind, this.spaceId()],
      );
      await tx.query(
        `update board_notes
            set assigned_to_id = null,
                claimed_by = '',
                updated_at = now(),
                version = version + 1
          where space_id = $5
            and (assigned_to_id = $1
             or claimed_by = $2
             or ($3::boolean and claimed_by = $4))
            and version < 2147483647`,
        [existing.id, existing.handle, nameIsUnique, existing.name, this.spaceId()],
      );
      for (const note of watched.rows) {
        const next = parseWatchList(note.watch_list).filter((id) => id !== existing.id);
        await tx.query(
          "update board_notes set watch_list = $2, updated_at = now(), version = version + 1 where id = $1 and space_id = $3 and version < 2147483647",
          [note.id, serializeWatchList(next), this.spaceId()],
        );
      }
      const roster = await tx.query<{ group_id: string }>(
        "select group_id from group_members where member_id = $1 and space_id = $2",
        [existing.id, this.spaceId()],
      );
      await tx.query("delete from record_watchers where member_id = $1 and space_id = $2", [existing.id, this.spaceId()]);
      await tx.query("delete from group_members where member_id = $1 and space_id = $2", [existing.id, this.spaceId()]);
      for (const row of roster.rows) {
        await tx.query(
          "update assignment_groups set version = version + 1, updated_at = now() where id = $1 and space_id = $2 and version < 2147483647",
          [row.group_id, this.spaceId()],
        );
      }
      if (revokeKeys) {
        const bound = await tx.query<{ id: string; token_hash: string }>(
          "select id, token_hash from mcp_keys where member_id = $1 and status = 'active'",
          [existing.id],
        );
        revokedKeys = bound.rows.map((row) => ({ id: row.id, tokenHash: row.token_hash }));
        await tx.query(
          `update mcp_keys
              set status = 'revoked', revoked_at = now(), member_id = null
            where member_id = $1 and status = 'active'`,
          [existing.id],
        );
        await tx.query("update mcp_keys set member_id = null where member_id = $1", [existing.id]);
      } else {
        await tx.query("update mcp_keys set member_id = null where member_id = $1", [existing.id]);
      }
      await tx.query(
        `update webhook_deliveries
            set status = 'dead',
                dead_reason = 'member_deleted',
                next_attempt_at = null,
                ok = false,
                error_message = case when coalesce(error_message, '') = '' then 'member_deleted' else error_message end
          where target_type = 'member'
            and target_id = $1
            and status in ('pending', 'retrying')`,
        [existing.id],
      );
      const gone = await tx.query<{ id: string }>(
        "delete from directory_members where id = $1 and space_id = $2 and version = $3 returning id",
        [existing.id, this.spaceId(), options.expectedVersion],
      );
      return Boolean(gone.rows[0]);
    });
    if (!deleted) {
      const current = await this.findMember(existing.id);
      if (!current) return null;
      throw new VersionConflictError(current, current.version);
    }
    if (revokeKeys && this.revocation && revokedKeys.length > 0) {
      const { appendRevocations } = await import("@open-mcp/core");
      appendRevocations(this.revocation, revokedKeys);
    }

    for (const row of assigned.rows) {
      const note = await this.getNoteById(row.id);
      if (!note) continue;
      await this.recordActivity({
        recordId: note.id,
        kind: "assigned",
        actor,
        summary: `Unassigned because Directory member ${existing.name} (@${existing.handle}) was removed`,
        metadata: { member_id: existing.id, reason: "member_deleted" },
      });
      await this.recordChange(note, "unassigned");
    }
    for (const row of watched.rows) {
      if (assigned.rows.some((item) => item.id === row.id)) continue;
      const note = await this.getNoteById(row.id);
      if (!note) continue;
      await this.recordActivity({
        recordId: note.id,
        kind: "watcher_changed",
        actor,
        summary: `Removed ${existing.name} from the Watch List because the Directory member was removed`,
        metadata: { member_id: existing.id, reason: "member_deleted" },
      });
      await this.recordChange(note, "watch_list");
    }

    this.emitChange("directory", existing.id);
    this.emitChange("board");
    this.emitChange("groups");
    this.emitChange("keys");
    this.emitChange("deliveries");
    this.enqueueNotify(() => this.notifyMemberDeleted(existing, actor, revokeKeys));
    return { member: existing, revokeKeys, preview };
  }

  private async collectDeletePreview(member: DirectoryMember): Promise<MemberDeletePreview> {
    const keys = await this.db.query<{ count: string | number }>(
      "select count(*)::int as count from mcp_keys where member_id = $1 and status = 'active' and space_id = $2",
      [member.id, this.spaceId()],
    );
    const deliveries = await this.db.query<{ count: string | number }>(
      `select count(*)::int as count from webhook_deliveries
        where target_type = 'member' and target_id = $1 and status in ('pending', 'retrying') and space_id = $2`,
      [member.id, this.spaceId()],
    );
    const assigned = await this.db.query<{ count: string | number }>(
      `select count(*)::int as count from board_notes
        where space_id = $5
          and (assigned_to_id = $1
           or claimed_by = $2
           or ($3::boolean and claimed_by = $4))`,
      [member.id, member.handle, await this.memberNameIsUnique(member), member.name, this.spaceId()],
    );
    const callers = await this.db.query<{ count: string | number }>(
      "select count(*)::int as count from board_notes where caller_id = $1 and space_id = $2",
      [member.id, this.spaceId()],
    );
    const watchNotes = await this.db.query<{ watch_list: string }>(
      "select watch_list from board_notes where space_id = $2 and watch_list like $1",
      [`%${member.id}%`, this.spaceId()],
    );
    const groups = await this.db.query<{ count: string | number }>(
      "select count(*)::int as count from group_members where member_id = $1 and space_id = $2",
      [member.id, this.spaceId()],
    );
    return {
      member,
      boundKeys: Number(keys.rows[0]?.count ?? 0),
      pendingDeliveries: Number(deliveries.rows[0]?.count ?? 0),
      assignedRecords: Number(assigned.rows[0]?.count ?? 0),
      callerRecords: Number(callers.rows[0]?.count ?? 0),
      watchListRecords: watchNotes.rows.filter((row) => parseWatchList(row.watch_list).includes(member.id)).length,
      groups: Number(groups.rows[0]?.count ?? 0),
      webhookConfigured: Boolean(member.webhookUrl),
      hasWebhookSecret: member.hasWebhookSecret,
      hasWebhookSigningSecret: member.hasWebhookSigningSecret,
      webhookLabels: member.webhookLabels,
    };
  }

  private async notifyMemberDeleted(
    member: DirectoryMember,
    actor: ActorRef | null,
    revokeKeys: boolean,
  ): Promise<void> {
    const eventId = randomUUID();
    const payload = {
      event: "member.deleted",
      timestamp: new Date().toISOString(),
      actor,
      member: { id: member.id, name: member.name, handle: member.handle, kind: member.kind },
      revoke_keys: revokeKeys,
    };
    const enqueue = async (input: { url: string; targetId: string; targetName: string }) => {
      if (!input.url) return;
      const deliveryId = await this.beginDelivery({
        targetType: "global",
        targetId: input.targetId,
        targetName: input.targetName,
        targetUrl: input.url,
        event: "member.deleted",
        recordId: "",
        payload,
        eventId,
        route: "global",
        spaceId: member.spaceId || DEFAULT_SPACE_ID,
      });
      await this.processDelivery(deliveryId);
    };

    const memberSpace = member.spaceId || DEFAULT_SPACE_ID;
    if (this.globalWebhookUrl && memberSpace === DEFAULT_SPACE_ID) {
      await enqueue({ url: this.globalWebhookUrl, targetId: "env", targetName: "OPEN_MCP_WEBHOOK_URL" });
    }
    const space = this.scopedSpace();
    const hooks = space
      ? await this.db.query<HookRow>("select * from note_hooks where space_id = $1", [space])
      : await this.db.query<HookRow>("select * from note_hooks");
    for (const hook of hooks.rows) {
      if (hook.enabled === false) continue;
      if ((hook.space_id || DEFAULT_SPACE_ID) !== memberSpace) continue;
      if (hook.environment !== "all" && hook.environment !== this.environment) continue;
      const filters = parseLabelFilters(hook.webhook_labels ?? "[]");
      if (filters.include.length > 0) continue;
      try {
        decryptHookBearer(hook.bearer_enc, this.hookSecret);
      } catch {
        continue;
      }
      await enqueue({ url: hook.url, targetId: hook.id, targetName: hook.name });
    }

    if (actor?.id) {
      // Actor loop suppression: remaining member webhooks are not notified of this Directory event.
    }
  }

  private async callerSnapshot(callerId: string): Promise<{ name: string; handle: string; kind: string }> {
    if (!callerId) return { name: "", handle: "", kind: "" };
    const member = await this.getMemberById(callerId);
    if (!member) return { name: "", handle: "", kind: "" };
    return { name: member.name, handle: member.handle, kind: member.kind };
  }

  async getDecryptedMemberSecret(
    idOrHandle: string,
  ): Promise<{ member: DirectoryMember; secret: string; signingSecret: string } | null> {
    const member = await this.findMember(idOrHandle);
    if (!member) return null;
    const res = await this.db.query<MemberRow>("select * from directory_members where id = $1 and space_id = $2", [member.id, this.spaceId()]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      member,
      secret: decryptHookBearer(row.webhook_secret_encrypted, this.hookSecret),
      signingSecret: decryptHookBearer(row.webhook_signing_secret_encrypted ?? "", this.hookSecret),
    };
  }

  async testMemberWebhook(
    idOrHandle: string,
    actor?: ActorRef | null,
  ): Promise<{ ok: boolean; status?: number; latencyMs: number; text: string }> {
    const decrypted = await this.getDecryptedMemberSecret(idOrHandle);
    if (!decrypted) {
      return { ok: false, latencyMs: 0, text: "Directory member not found." };
    }
    if (!decrypted.member.webhookUrl) {
      return { ok: false, latencyMs: 0, text: "This member has no webhook URL configured." };
    }
    const recipient = toActorRef(decrypted.member)!;
    const payload = {
      event: "test" as const,
      timestamp: new Date().toISOString(),
      actor: actor ?? null,
      recipient,
      record: null,
      test: true,
      source: "open-mcp",
    };
    const eventId = randomUUID();
    const deliveryId = await this.beginDelivery({
      targetType: "member",
      targetId: decrypted.member.id,
      targetName: decrypted.member.name,
      targetUrl: decrypted.member.webhookUrl,
      event: "test",
      recordId: "",
      payload: { ...payload, event_id: eventId },
      eventId,
      route: "test",
      spaceId: decrypted.member.spaceId || DEFAULT_SPACE_ID,
    });
    await this.processDelivery(deliveryId, { immediateRetries: true });
    const updated = await this.getDelivery(deliveryId);
    return {
      ok: Boolean(updated?.ok),
      status: updated?.httpStatus ?? undefined,
      latencyMs: updated?.latencyMs ?? 0,
      text: updated?.ok
        ? `Webhook responded with HTTP ${updated.httpStatus} in ${updated.latencyMs}ms.`
        : updated?.errorMessage || "Webhook request failed.",
    };
  }

  async ensureOwnerMember(input: { name?: string; handle?: string; role?: string } = {}): Promise<DirectoryMember> {
    const name = (input.name ?? "Owner").trim().slice(0, 80) || "Owner";
    const handle = normalizeHandle(input.handle?.trim() || deriveHandleFromName(name) || "owner");
    const existing = (await this.findMember(handle)) ?? (await this.findMember(name));
    if (existing) return existing;
    const users = (await this.listMembers()).filter((member) => member.kind === "user");
    if (users.length > 0 && !input.name && !input.handle) return users[0];
    return this.createMember({
      name,
      handle,
      kind: "user",
      role: input.role?.trim() || "Owner",
    });
  }

  // ---- Projects ----

  async listProjects(includeArchived = false): Promise<ProjectRecord[]> {
    const space = this.scopedSpace();
    const sql = includeArchived
      ? space
        ? "select * from projects where space_id = $1 order by archived_at nulls first, lower(name) asc"
        : "select * from projects order by archived_at nulls first, lower(name) asc"
      : space
        ? "select * from projects where space_id = $1 and archived_at is null order by lower(name) asc"
        : "select * from projects where archived_at is null order by lower(name) asc";
    const res = await this.db.query<ProjectRow>(sql, space ? [space] : []);
    return res.rows.map(toProject);
  }

  async findProject(nameOrSlug: string): Promise<ProjectRecord | null> {
    const trimmed = nameOrSlug.trim();
    if (!trimmed) return null;
    const slug = slugify(trimmed);
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<ProjectRow>(
          "select * from projects where space_id = $3 and (id = $2 or slug = $1 or lower(name) = lower($2)) limit 1",
          [slug, trimmed, space],
        )
      : await this.db.query<ProjectRow>(
          "select * from projects where id = $2 or slug = $1 or lower(name) = lower($2) limit 1",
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
          "update projects set name = $2, description = $3, archived_at = null, updated_at = now(), version = version + 1 where id = $1 and space_id = $4 and version < 2147483647 returning *",
          [existing.id, name, description || existing.description, this.spaceId()],
        );
        if (!res.rows[0]) throw new VersionConflictError(existing, existing.version);
        const restored = toProject(res.rows[0]);
        this.emitChange("projects", restored.id);
        return restored;
      }
      return existing;
    }

    const res = await this.db.query<ProjectRow>(
      `insert into projects (id, name, slug, description, space_id)
       values ($1, $2, $3, $4, $5)
       returning *`,
      [randomUUID(), name, slug, description, this.spaceId()],
    );
    const project = toProject(res.rows[0]);
    this.emitChange("projects", project.id);
    return project;
  }

  async updateProject(
    idOrName: string,
    input: { name?: string; description?: string; expectedVersion?: number },
  ): Promise<ProjectRecord> {
    return this.db.withTransaction(() => this.updateProjectInTx(idOrName, input));
  }

  private async updateProjectInTx(
    idOrName: string,
    input: { name?: string; description?: string; expectedVersion?: number },
  ): Promise<ProjectRecord> {
    const trimmed = idOrName.trim();
    if (!trimmed) throw new Error("Project id is required");
    const slug = slugify(trimmed);
    const space = this.scopedSpace();
    const existingRes = space
      ? await this.db.query<ProjectRow>(
          "select * from projects where space_id = $3 and (id = $1 or slug = $2 or lower(name) = lower($1)) limit 1",
          [trimmed, slug, space],
        )
      : await this.db.query<ProjectRow>(
          "select * from projects where id = $1 or slug = $2 or lower(name) = lower($1) limit 1",
          [trimmed, slug],
        );
    const existing = existingRes.rows[0];
    if (!existing) throw notFoundError(`Project not found: ${idOrName}`);

    const nextName = input.name !== undefined ? input.name.trim().slice(0, 80) : existing.name;
    if (!nextName) throw new Error("Project name cannot be empty");
    const nextSlug = slugify(nextName);
    if (!nextSlug) throw new Error("Project name must contain letters or numbers");
    if (nextSlug !== existing.slug) {
      const clash = await this.findProject(nextName);
      if (clash && clash.id !== existing.id) throw new Error(`Project "${nextName}" already exists`);
    }
    const nextDesc =
      input.description !== undefined ? input.description.trim().slice(0, 400) : existing.description;

    const res = await this.db.query<ProjectRow>(
      `update projects
       set name = $2, slug = $3, description = $4, updated_at = now(), version = version + 1
       where id = $1
         and space_id = $5
         and version < 2147483647
         and ($6::int is null or version = $6)
       returning *`,
      [existing.id, nextName, nextSlug, nextDesc, this.spaceId(), input.expectedVersion ?? null],
    );
    if (!res.rows[0]) {
      const current = await this.db.query<ProjectRow>("select * from projects where id = $1 and space_id = $2 limit 1", [existing.id, this.spaceId()]);
      if (!current.rows[0]) throw notFoundError(`Project not found: ${idOrName}`);
      const project = toProject(current.rows[0]);
      throw new VersionConflictError(project, project.version);
    }
    if (existing.name !== nextName) {
      await this.db.query(
        "update board_notes set project = $2, updated_at = now(), version = version + 1 where lower(project) = lower($1) and space_id = $3 and version < 2147483647",
        [existing.name, nextName, this.spaceId()],
      );
    }
    const project = toProject(res.rows[0]);
    this.emitChange("projects", project.id);
    this.emitChange("board");
    return project;
  }

  async archiveProject(idOrName: string, expectedVersion?: number): Promise<ProjectRecord | null> {
    const trimmed = idOrName.trim();
    if (!trimmed) return null;
    const slug = slugify(trimmed);
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<ProjectRow>(
          `update projects
           set archived_at = now(), updated_at = now(), version = version + 1
           where space_id = $3
             and (id = $1 or slug = $2 or lower(name) = lower($1))
             and archived_at is null
             and version < 2147483647
             and ($4::int is null or version = $4)
           returning *`,
          [trimmed, slug, space, expectedVersion ?? null],
        )
      : await this.db.query<ProjectRow>(
          `update projects
           set archived_at = now(), updated_at = now(), version = version + 1
           where (id = $1 or slug = $2 or lower(name) = lower($1))
             and archived_at is null
             and version < 2147483647
             and ($3::int is null or version = $3)
           returning *`,
          [trimmed, slug, expectedVersion ?? null],
        );
    if (res.rows[0]) {
      const project = toProject(res.rows[0]);
      this.emitChange("projects", project.id);
      return project;
    }
    const currentRes = space
      ? await this.db.query<ProjectRow>(
          "select * from projects where space_id = $3 and (id = $1 or slug = $2 or lower(name) = lower($1)) limit 1",
          [trimmed, slug, space],
        )
      : await this.db.query<ProjectRow>(
          "select * from projects where id = $1 or slug = $2 or lower(name) = lower($1) limit 1",
          [trimmed, slug],
        );
    if (!currentRes.rows[0]) return null;
    const current = toProject(currentRes.rows[0]);
    if (expectedVersion != null && current.version !== expectedVersion) {
      throw new VersionConflictError(current, current.version);
    }
    if (current.version >= MAX_VERSION) throw new VersionConflictError(current, current.version);
    return current.archivedAt ? current : null;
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
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<GroupRow>(
          "select * from assignment_groups where space_id = $1 order by lower(name) asc",
          [space],
        )
      : await this.db.query<GroupRow>(
          "select * from assignment_groups order by lower(name) asc",
        );
    const memberMap = await this.memberMap();
    const roster = space
      ? await this.db.query<GroupMemberRow>("select * from group_members where space_id = $1 order by created_at asc", [space])
      : await this.db.query<GroupMemberRow>("select * from group_members order by created_at asc");
    const byGroup = new Map<string, MemberSummary[]>();
    for (const row of roster.rows) {
      const member = toMemberSummary(memberMap.get(row.member_id) ?? null);
      if (!member) continue;
      const list = byGroup.get(row.group_id) ?? [];
      list.push(member);
      byGroup.set(row.group_id, list);
    }
    return Promise.all(res.rows.map((row) => this.flagGroup(toGroup(row, byGroup.get(row.id) ?? []))));
  }

  async listGroupMembers(idOrName: string): Promise<MemberSummary[]> {
    const group = await this.findGroup(idOrName);
    if (!group) throw new ScopeError(NOT_FOUND, 404, -32004);
    const memberMap = await this.memberMap();
    const res = await this.db.query<GroupMemberRow>(
      "select * from group_members where group_id = $1 and space_id = $2 order by created_at asc",
      [group.id, this.spaceId()],
    );
    return res.rows
      .map((row) => toMemberSummary(memberMap.get(row.member_id) ?? null))
      .filter((item): item is MemberSummary => Boolean(item));
  }

  private async bumpGroupVersionOrConflict(groupId: string, expectedVersion: number): Promise<void> {
    const bumped = await this.db.query(
      `update assignment_groups
          set version = version + 1, updated_at = now()
        where id = $1
          and space_id = $3
          and version = $2
          and version < 2147483647`,
      [groupId, expectedVersion, this.spaceId()],
    );
    if ((bumped.rowCount ?? 0) === 0) {
      const latest = await this.getGroup(groupId);
      if (!latest) throw notFoundError(`Assignment group not found: ${groupId}`);
      throw new VersionConflictError(latest, latest.version);
    }
  }

  async addGroupMember(idOrName: string, memberIdOrHandle: string, expectedVersion?: number): Promise<MemberSummary[]> {
    const group = await this.findGroup(idOrName);
    if (!group) throw new ScopeError(NOT_FOUND, 404, -32004);
    if (expectedVersion == null) throw new VersionRequiredError();
    const member = await this.findMember(memberIdOrHandle);
    if (!member) throw notFoundError(`Directory member not found: ${memberIdOrHandle}`);
    await this.db.withTransaction(async () => {
      const current = await this.getGroup(group.id);
      if (!current) throw notFoundError(`Assignment group not found: ${idOrName}`);
      if (current.version !== expectedVersion) throw new VersionConflictError(current, current.version);
      const existing = await this.db.query<{ id: string }>(
        "select id from group_members where group_id = $1 and member_id = $2 and space_id = $3 limit 1",
        [group.id, member.id, this.spaceId()],
      );
      if (existing.rows[0]) return;
      await this.bumpGroupVersionOrConflict(group.id, expectedVersion);
      await this.db.query(
        `insert into group_members (id, group_id, member_id, space_id)
         values ($1, $2, $3, $4)
         on conflict (group_id, member_id) do nothing`,
        [randomUUID(), group.id, member.id, this.spaceId()],
      );
    });
    this.emitChange("groups", group.id);
    return this.listGroupMembers(group.id);
  }

  async removeGroupMember(idOrName: string, memberIdOrHandle: string, expectedVersion?: number): Promise<MemberSummary[]> {
    const group = await this.findGroup(idOrName);
    if (!group) throw new ScopeError(NOT_FOUND, 404, -32004);
    if (expectedVersion == null) throw new VersionRequiredError();
    const member = await this.findMember(memberIdOrHandle);
    if (!member) throw notFoundError(`Directory member not found: ${memberIdOrHandle}`);
    await this.db.withTransaction(async () => {
      const current = await this.getGroup(group.id);
      if (!current) throw notFoundError(`Assignment group not found: ${idOrName}`);
      if (current.version !== expectedVersion) throw new VersionConflictError(current, current.version);
      const existing = await this.db.query<{ id: string }>(
        "select id from group_members where group_id = $1 and member_id = $2 and space_id = $3 limit 1",
        [group.id, member.id, this.spaceId()],
      );
      if (!existing.rows[0]) return;
      await this.bumpGroupVersionOrConflict(group.id, expectedVersion);
      await this.db.query("delete from group_members where group_id = $1 and member_id = $2 and space_id = $3", [group.id, member.id, this.spaceId()]);
    });
    this.emitChange("groups", group.id);
    return this.listGroupMembers(group.id);
  }

  async listGroupIdsForMember(memberId: string): Promise<string[]> {
    const trimmed = memberId.trim();
    if (!trimmed) return [];
    const res = await this.db.query<{ group_id: string }>(
      "select group_id from group_members where member_id = $1 and space_id = $2",
      [trimmed, this.spaceId()],
    );
    return res.rows.map((row) => row.group_id);
  }

  async testGroupWebhook(
    idOrName: string,
    actor?: ActorRef | null,
  ): Promise<{ ok: boolean; status?: number; latencyMs: number; text: string }> {
    const group = await this.findGroup(idOrName);
    if (!group) return { ok: false, latencyMs: 0, text: "Assignment group not found." };
    if (!group.webhook_url) return { ok: false, latencyMs: 0, text: "This group has no webhook URL configured." };
    let bearer = "";
    try {
      bearer = decryptHookBearer(group.webhook_bearer_enc, this.hookSecret);
    } catch {
      return { ok: false, latencyMs: 0, text: "Group webhook secret could not be decrypted." };
    }
    const payload = {
      test: true,
      source: "open-mcp",
      event: "test",
      group: group.name,
      actor: actor ?? null,
    };
    void bearer;
    const eventId = randomUUID();
    const deliveryId = await this.beginDelivery({
      targetType: "group",
      targetId: group.id,
      targetName: group.name,
      targetUrl: group.webhook_url,
      event: "test",
      recordId: "",
      payload: { ...payload, event_id: eventId },
      eventId,
      route: "test",
      spaceId: group.space_id || DEFAULT_SPACE_ID,
    });
    await this.processDelivery(deliveryId, { immediateRetries: true });
    const updated = await this.getDelivery(deliveryId);
    return {
      ok: Boolean(updated?.ok),
      status: updated?.httpStatus ?? undefined,
      latencyMs: updated?.latencyMs ?? 0,
      text: updated?.ok
        ? `Webhook responded with HTTP ${updated.httpStatus} in ${updated.latencyMs}ms.`
        : updated?.errorMessage || "Webhook request failed.",
    };
  }

  async getGroup(idOrNameOrSlug: string): Promise<AssignmentGroup | null> {
    const row = await this.findGroup(idOrNameOrSlug);
    if (!row) return null;
    const groups = await this.listGroups();
    return groups.find((group) => group.id === row.id) ?? this.flagGroup(toGroup(row));
  }

  async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.withTransaction(() => fn());
  }

  async findGroup(idOrNameOrSlug: string): Promise<GroupRow | null> {
    const trimmed = idOrNameOrSlug.trim();
    if (!trimmed) return null;
    const slug = slugify(trimmed);
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<GroupRow>(
          "select * from assignment_groups where space_id = $3 and (id = $1 or slug = $2 or lower(name) = lower($1)) limit 1",
          [trimmed, slug, space],
        )
      : await this.db.query<GroupRow>(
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
    webhookSigningSecret?: string;
    generateSigningSecret?: boolean;
    webhookLabels?: string[] | string;
  }): Promise<AssignmentGroup> {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Group name is required");
    const slug = slugify(name);
    if (!slug) throw new Error("Group name must contain letters or numbers");
    const description = (input.description ?? "").trim().slice(0, 400);

    let webhookUrl = "";
    if (input.webhookUrl?.trim()) {
      webhookUrl = await this.normalizeTargetUrl(input.webhookUrl);
    }
    const webhookBearerEnc = input.webhookBearer?.trim()
      ? encryptHookBearer(input.webhookBearer, this.hookSecret)
      : "";
    const signingPlain = this.resolveSigningSecretOnCreate({
      webhookUrl,
      generateSigningSecret: input.generateSigningSecret,
      webhookSigningSecret: input.webhookSigningSecret,
    });
    const signingEnc = signingPlain ? encryptHookBearer(signingPlain, this.hookSecret) : "";
    const labels = serializeLabelFilters(input.webhookLabels ?? [], { strict: true });

    const existing = await this.findGroup(name);
    if (existing) {
      throw new Error(`Assignment group "${existing.name}" already exists`);
    }

    const res = await this.db.query<GroupRow>(
      `insert into assignment_groups (id, name, slug, description, webhook_url, webhook_bearer_enc, webhook_signing_secret_enc, webhook_labels, space_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [randomUUID(), name, slug, description, webhookUrl, webhookBearerEnc, signingEnc, labels, this.spaceId()],
    );
    const group = await this.flagGroup(toGroup(res.rows[0]));
    this.emitChange("groups", group.id);
    if (signingPlain) this.lastGeneratedSigningSecret = signingPlain;
    return group;
  }

  async updateGroup(
    idOrName: string,
    input: {
      name?: string;
      description?: string;
      webhookUrl?: string | null;
      webhookBearer?: string | null;
      webhookSigningSecret?: string | null;
      generateSigningSecret?: boolean;
      webhookEnabled?: boolean;
      webhookLabels?: string[] | string;
      expectedVersion?: number;
    },
  ): Promise<AssignmentGroup> {
    const existing = await this.findGroup(idOrName);
    if (!existing) throw notFoundError(`Assignment group not found: ${idOrName}`);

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
        nextUrl = await this.normalizeTargetUrl(input.webhookUrl);
      }
    }

    let nextBearerEnc = existing.webhook_bearer_enc;
    if (input.webhookBearer !== undefined) {
      nextBearerEnc = input.webhookBearer && input.webhookBearer.trim()
        ? encryptHookBearer(input.webhookBearer, this.hookSecret)
        : "";
    }

    let nextSigning = existing.webhook_signing_secret_enc ?? "";
    let nextPrevious = existing.webhook_signing_secret_previous_enc ?? "";
    let nextRotatedAt = existing.webhook_signing_rotated_at ?? null;
    if (input.generateSigningSecret) {
      const generated = generateSigningSecret();
      if (nextSigning) {
        nextPrevious = nextSigning;
        nextRotatedAt = new Date().toISOString();
      }
      nextSigning = encryptHookBearer(generated, this.hookSecret);
      this.lastGeneratedSigningSecret = generated;
    } else if (input.webhookSigningSecret !== undefined) {
      nextSigning = input.webhookSigningSecret && String(input.webhookSigningSecret).trim()
        ? encryptHookBearer(String(input.webhookSigningSecret), this.hookSecret)
        : "";
      nextPrevious = "";
      nextRotatedAt = null;
    } else if (!existing.webhook_url && nextUrl && !nextSigning) {
      const generated = generateSigningSecret();
      nextSigning = encryptHookBearer(generated, this.hookSecret);
      this.lastGeneratedSigningSecret = generated;
    }
    const nextLabels = input.webhookLabels !== undefined
      ? serializeLabelFilters(input.webhookLabels, { strict: true })
      : existing.webhook_labels ?? "[]";
    const urlAdded = !existing.webhook_url && Boolean(nextUrl);
    const nextEnabled =
      input.webhookEnabled !== undefined
        ? Boolean(input.webhookEnabled)
        : !nextUrl
          ? false
          : urlAdded
            ? true
            : existing.webhook_enabled !== false;

    const res = await this.db.query<GroupRow>(
      `update assignment_groups
       set name = $2, slug = $3, description = $4, webhook_url = $5, webhook_bearer_enc = $6,
           webhook_signing_secret_enc = $7, webhook_labels = $8, webhook_enabled = $9,
           webhook_signing_secret_previous_enc = $10, webhook_signing_rotated_at = $11,
           updated_at = now(),
           version = version + 1
       where id = $1
         and space_id = $12
         and version < 2147483647
         and ($13::int is null or version = $13)
       returning *`,
      [existing.id, nextName, nextSlug, nextDesc, nextUrl, nextBearerEnc, nextSigning, nextLabels, nextEnabled, nextPrevious, nextRotatedAt, this.spaceId(), input.expectedVersion ?? null],
    );
    if (!res.rows[0]) {
      const current = await this.findGroup(existing.id);
      if (!current) throw notFoundError(`Assignment group not found: ${idOrName}`);
      throw new VersionConflictError(await this.flagGroup(toGroup(current)), rowVersion(current.version));
    }
    const group = await this.flagGroup(toGroup(res.rows[0]));
    if (!group.webhookUrl || !group.webhookEnabled) {
      await this.cancelQueuedDeliveries("group", group.id, group.webhookUrl ? "hook_disabled" : "hook_deleted");
    }
    this.emitChange("groups", group.id);
    return group;
  }

  async deleteGroup(idOrName: string, expectedVersion?: number): Promise<AssignmentGroup | null> {
    const existing = await this.findGroup(idOrName);
    if (!existing) return null;
    const current = await this.getGroup(existing.id);
    if (!current) return null;
    if (expectedVersion == null) throw new VersionRequiredError();
    const deleted = await this.db.withTransaction(async () => {
      const locked = await this.db.query<{ id: string }>(
        "select id from assignment_groups where id = $1 and space_id = $2 and version = $3 for update",
        [existing.id, this.spaceId(), expectedVersion],
      );
      if (!locked.rows[0]) return false;
      await this.cancelQueuedDeliveries("group", existing.id, "hook_deleted");
      await this.db.query("delete from group_members where group_id = $1 and space_id = $2", [existing.id, this.spaceId()]);
      await this.db.query(
        "update board_notes set group_id = null, audience = '', updated_at = now(), version = version + 1 where group_id = $1 and space_id = $2 and version < 2147483647",
        [existing.id, this.spaceId()],
      );
      const gone = await this.db.query<{ id: string }>(
        "delete from assignment_groups where id = $1 and space_id = $2 and version = $3 returning id",
        [existing.id, this.spaceId(), expectedVersion],
      );
      return Boolean(gone.rows[0]);
    });
    if (!deleted) {
      const latest = await this.getGroup(existing.id);
      if (!latest) return null;
      throw new VersionConflictError(latest, latest.version);
    }
    this.emitChange("groups", existing.id);
    this.emitChange("board");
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

  async resolveOptionalGroup(raw?: string | null, groupId?: string | null): Promise<{ name: string; id: string }> {
    if (groupId?.trim()) {
      const byId = await this.findGroup(groupId.trim());
      if (byId) return { name: byId.name, id: byId.id };
    }
    const name = (raw ?? "").trim();
    if (!name) return { name: "", id: "" };
    const existing = await this.findGroup(name);
    if (existing) return { name: existing.name, id: existing.id };
    const created = await this.createGroup({ name });
    return { name: created.name, id: created.id };
  }

  // ---- Global Webhooks ----

  async listHooks(): Promise<NoteHookRecord[]> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<HookRow>(
          "select * from note_hooks where space_id = $1 order by lower(name) asc",
          [space],
        )
      : await this.db.query<HookRow>(
          "select * from note_hooks order by lower(name) asc",
        );
    return Promise.all(res.rows.map((row) => this.flagHook(toHook(row))));
  }

  async saveHook(input: {
    id?: string;
    name: string;
    url: string;
    bearer?: string;
    signingSecret?: string;
    generateSigningSecret?: boolean;
    enabled?: boolean;
    webhookEnabled?: boolean;
    webhookLabels?: string[] | string;
    environment?: "preview" | "production" | "all";
    expectedVersion?: number;
  }): Promise<NoteHookRecord> {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new Error("Webhook name is required");
    const url = await this.normalizeTargetUrl(input.url);
    const environment = input.environment ?? "all";
    const signingPlain = this.resolveSigningSecretOnCreate({
      webhookUrl: url,
      generateSigningSecret: input.generateSigningSecret,
      webhookSigningSecret: input.signingSecret,
    });

    if (input.id) {
      const space = this.spaceId();
      const existing = await this.db.query<HookRow>(
        "select * from note_hooks where id = $1 and space_id = $2",
        [input.id, space],
      );
      const row = existing.rows[0];
      if (!row) throw notFoundError("Webhook not found");
      const bearerEnc =
        input.bearer !== undefined
          ? input.bearer.trim()
            ? encryptHookBearer(input.bearer, this.hookSecret)
            : ""
          : row.bearer_enc;
      let signingEnc = row.signing_secret_enc ?? "";
      let previousEnc = row.signing_secret_previous_enc ?? "";
      let rotatedAt = row.signing_rotated_at ?? null;
      let generated = "";
      if (input.generateSigningSecret) {
        generated = generateSigningSecret();
        if (signingEnc) {
          previousEnc = signingEnc;
          rotatedAt = new Date().toISOString();
        }
        signingEnc = encryptHookBearer(generated, this.hookSecret);
      } else if (input.signingSecret !== undefined) {
        signingEnc = signingPlain ? encryptHookBearer(signingPlain, this.hookSecret) : "";
        previousEnc = "";
        rotatedAt = null;
      } else if (!row.url && url && !signingEnc) {
        generated = generateSigningSecret();
        signingEnc = encryptHookBearer(generated, this.hookSecret);
      }
      const labels = input.webhookLabels !== undefined ? serializeLabelFilters(input.webhookLabels, { strict: true }) : row.webhook_labels ?? "[]";
      const requestedEnabled = input.webhookEnabled !== undefined ? input.webhookEnabled : input.enabled;
      const urlAdded = !row.url && Boolean(url);
      const enabled =
        requestedEnabled !== undefined
          ? Boolean(requestedEnabled)
          : !url
            ? false
            : urlAdded
              ? true
              : row.enabled !== false;
      const res = await this.db.query<HookRow>(
        `update note_hooks set name = $2, url = $3, bearer_enc = $4, environment = $5,
                signing_secret_enc = $6, webhook_labels = $7, enabled = $8,
                signing_secret_previous_enc = $9, signing_rotated_at = $10, updated_at = now(),
                version = version + 1
         where id = $1
           and space_id = $11
           and version < 2147483647
           and ($12::int is null or version = $12)
         returning *`,
        [input.id, name, url, bearerEnc, environment, signingEnc, labels, enabled, previousEnc, rotatedAt, space, input.expectedVersion ?? null],
      );
      if (!res.rows[0]) {
        const current = await this.db.query<HookRow>("select * from note_hooks where id = $1 and space_id = $2", [input.id, this.spaceId()]);
        if (!current.rows[0]) throw notFoundError("Webhook not found");
        const hook = await this.flagHook(toHook(current.rows[0]));
        throw new VersionConflictError(hook, hook.version);
      }
      if (generated) this.lastGeneratedSigningSecret = generated;
      const hook = await this.flagHook(toHook(res.rows[0]));
      if (!hook.enabled) await this.cancelQueuedDeliveries("global", hook.id, "hook_disabled");
      return hook;
    }

    const bearerEnc = input.bearer?.trim()
      ? encryptHookBearer(input.bearer, this.hookSecret)
      : "";
    const signingEnc = signingPlain ? encryptHookBearer(signingPlain, this.hookSecret) : "";
    const res = await this.db.query<HookRow>(
      `insert into note_hooks (id, environment, name, url, bearer_enc, signing_secret_enc, webhook_labels, space_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning *`,
      [randomUUID(), environment, name, url, bearerEnc, signingEnc, serializeLabelFilters(input.webhookLabels ?? [], { strict: true }), this.spaceId()],
    );
    if (signingPlain) this.lastGeneratedSigningSecret = signingPlain;
    return this.flagHook(toHook(res.rows[0]));
  }

  async deleteHook(id: string, expectedVersion?: number): Promise<boolean> {
    if (expectedVersion == null) throw new VersionRequiredError();
    const space = this.scopedSpace();
    const existing = space
      ? await this.db.query("select id from note_hooks where id = $1 and space_id = $2", [id, space])
      : await this.db.query("select id from note_hooks where id = $1", [id]);
    if (!existing.rows[0]) return false;
    const deleted = await this.db.withTransaction(async () => {
      const locked = space
        ? await this.db.query<{ id: string }>(
            "select id from note_hooks where id = $1 and space_id = $2 and version = $3 for update",
            [id, space, expectedVersion],
          )
        : await this.db.query<{ id: string }>(
            "select id from note_hooks where id = $1 and version = $2 for update",
            [id, expectedVersion],
          );
      if (!locked.rows[0]) return false;
      const gone = space
        ? await this.db.query<{ id: string }>(
            "delete from note_hooks where id = $1 and space_id = $2 and version = $3 returning id",
            [id, space, expectedVersion],
          )
        : await this.db.query<{ id: string }>(
            "delete from note_hooks where id = $1 and version = $2 returning id",
            [id, expectedVersion],
          );
      if (!gone.rows[0]) return false;
      await this.cancelQueuedDeliveries("global", id, "hook_deleted");
      return true;
    });
    if (!deleted) {
      const latest = (await this.listHooks()).find((hook) => hook.id === id);
      if (!latest) return false;
      throw new VersionConflictError(latest, latest.version);
    }
    return true;
  }

  async disableHook(id: string): Promise<NoteHookRecord | null> {
    const space = this.scopedSpace();
    const existing = space
      ? await this.db.query<HookRow>("select * from note_hooks where id = $1 and space_id = $2 limit 1", [id, space])
      : await this.db.query<HookRow>("select * from note_hooks where id = $1 limit 1", [id]);
    const row = existing.rows[0];
    if (!row) return null;
    const res = space
      ? await this.db.query<HookRow>(
          "update note_hooks set enabled = false, updated_at = now() where id = $1 and space_id = $2 returning *",
          [id, space],
        )
      : await this.db.query<HookRow>(
          "update note_hooks set enabled = false, updated_at = now() where id = $1 returning *",
          [id],
        );
    await this.cancelQueuedDeliveries("global", id, "hook_disabled");
    return this.flagHook(toHook(res.rows[0]));
  }

  async getDecryptedHook(id: string): Promise<{ url: string; bearer: string; signingSecret: string } | null> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<HookRow>("select * from note_hooks where id = $1 and space_id = $2 limit 1", [id, space])
      : await this.db.query<HookRow>("select * from note_hooks where id = $1 limit 1", [id]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      url: row.url,
      bearer: decryptHookBearer(row.bearer_enc, this.hookSecret),
      signingSecret: decryptHookBearer(row.signing_secret_enc ?? "", this.hookSecret),
    };
  }

  beginBackupRestore(): void {
    this.restoreWebhooksSuppressed = true;
    this.lastRestoreCompletedSpaces = [];
  }

  endBackupRestore(): void {
    this.restoreWebhooksSuppressed = false;
  }

  async notifyNoteChange(notice: NoteNotice, eventId = randomUUID()): Promise<void> {
    if (this.recordWebhooksSuppressed()) return;
    const spaceId = (await this.recordSpaceId(notice.id)) || this.spaceId();
    const seen = new Set<string>();
    const enqueue = async (input: {
      url: string;
      targetType: WebhookTargetType;
      targetId: string;
      targetName: string;
      route: string;
      payload: unknown;
    }) => {
      const key = `${input.targetType}:${input.targetId || input.url}`;
      if (seen.has(key) || !input.url) return;
      seen.add(key);
      const deliveryId = await this.beginDelivery({
        targetType: input.targetType,
        targetId: input.targetId,
        targetName: input.targetName,
        targetUrl: input.url,
        event: notice.event,
        recordId: notice.id,
        payload: input.payload,
        eventId,
        route: input.route,
        spaceId,
      });
      await this.processDelivery(deliveryId);
    };

    if (this.globalWebhookUrl && spaceId === DEFAULT_SPACE_ID) {
      await enqueue({
        url: this.globalWebhookUrl,
        targetType: "global",
        targetId: "env",
        targetName: "OPEN_MCP_WEBHOOK_URL",
        route: "global",
        payload: {
          id: notice.id,
          event: notice.event,
          title: notice.title,
          status: notice.status,
          for: notice.for,
          project: notice.project,
        },
      });
    }

    try {
      const note = await this.getNoteById(notice.id);
      const labels = recordLabels({ tags: note?.tags ?? [], audience: notice.for || note?.audience });
      const space = this.scopedSpace();
    const hooks = space
      ? await this.db.query<HookRow>("select * from note_hooks where space_id = $1", [space])
      : await this.db.query<HookRow>("select * from note_hooks");
      for (const hook of hooks.rows) {
        if (hook.enabled === false) continue;
        if ((hook.space_id || DEFAULT_SPACE_ID) !== spaceId) continue;
        if (hook.environment !== "all" && hook.environment !== this.environment) continue;
        if (!globalHookMatchesLabels(hook.webhook_labels ?? "[]", labels)) continue;
        const labelMatch = parseLabelFilters(hook.webhook_labels ?? "[]").entries.length > 0;
        try {
          decryptHookBearer(hook.bearer_enc, this.hookSecret);
        } catch {
          continue;
        }
        await enqueue({
          url: hook.url,
          targetType: "global",
          targetId: hook.id,
          targetName: hook.name,
          route: labelMatch ? "label" : "global",
          payload: {
            id: notice.id,
            event: notice.event,
            title: notice.title,
            status: notice.status,
            for: notice.for,
            project: notice.project,
            tags: note?.tags ?? [],
          },
        });
      }

      if (notice.for) {
        const group = await this.findGroup(notice.for);
        if (group?.webhook_url && group.webhook_enabled !== false && (group.space_id || DEFAULT_SPACE_ID) === spaceId) {
          try {
            decryptHookBearer(group.webhook_bearer_enc, this.hookSecret);
            await enqueue({
              url: group.webhook_url,
              targetType: "group",
              targetId: group.id,
              targetName: group.name,
              route: "group",
              payload: {
                id: notice.id,
                event: notice.event,
                title: notice.title,
                status: notice.status,
                for: notice.for,
                project: notice.project,
              },
            });
          } catch {
            // Skip group webhook with undecryptable secret
          }
        }
      }

      const groups = space
        ? await this.db.query<GroupRow>("select * from assignment_groups where space_id = $1", [space])
        : await this.db.query<GroupRow>("select * from assignment_groups");
      for (const group of groups.rows) {
        if (!group.webhook_url) continue;
        if (group.webhook_enabled === false) continue;
        if ((group.space_id || DEFAULT_SPACE_ID) !== spaceId) continue;
        if (!subscriptionMatchesLabels(group.webhook_labels ?? "[]", labels)) continue;
        try {
          decryptHookBearer(group.webhook_bearer_enc, this.hookSecret);
          await enqueue({
            url: group.webhook_url,
            targetType: "group",
            targetId: group.id,
            targetName: group.name,
            route: "label",
            payload: {
              id: notice.id,
              event: notice.event,
              title: notice.title,
              status: notice.status,
              for: notice.for,
              project: notice.project,
              tags: note?.tags ?? [],
            },
          });
        } catch {
          // Skip group webhook with undecryptable secret
        }
      }
    } catch {
      // Never fail a note write because a webhook failed
    }
  }

  private enqueueNotify(task: () => Promise<void>): void {
    this.pendingNotify = this.pendingNotify.then(task).catch(() => undefined);
  }

  async flushNotifications(): Promise<void> {
    await this.pendingNotify;
    await this.drainDueDeliveries();
  }

  private fireNotice(notice: NoteNotice, eventId = randomUUID()): void {
    if (this.recordWebhooksSuppressed()) return;
    this.enqueueNotify(() => this.notifyNoteChange(notice, eventId));
  }

  private async routeMemberWebhooks(input: {
    event: RoutingEvent;
    note: BoardNote;
    actor: ActorRef | null;
    comment?: string;
    changes?: Record<string, unknown>;
    eventId?: string;
  }): Promise<void> {
    if (this.recordWebhooksSuppressed()) return;
    const recipientIds = new Set<string>();
    const routes = new Map<string, string>();
    const mark = (id: string, route: string) => {
      if (!id) return;
      recipientIds.add(id);
      if (!routes.has(id)) routes.set(id, route);
    };
    if (ASSIGNEE_ROUTING_EVENTS.includes(input.event) && input.note.assignedToId) {
      mark(input.note.assignedToId, "assignee");
    }
    if (WATCH_ROUTING_EVENTS.includes(input.event)) {
      if (input.note.callerId) mark(input.note.callerId, "watch");
      for (const id of input.note.watchList) mark(id, "watch");
    }
    if (ASSIGNEE_ROUTING_EVENTS.includes(input.event) && input.note.groupId) {
      const roster = await this.listGroupMembers(input.note.groupId).catch(() => []);
      for (const member of roster) mark(member.id, "group");
    }

    const labels = recordLabels({ tags: input.note.tags, audience: input.note.audience });
    const members = await this.listMembers();
    for (const member of members) {
      if (subscriptionMatchesLabels(member.webhookLabels, labels)) mark(member.id, "label");
    }

    const eventId = input.eventId || randomUUID();
    for (const memberId of recipientIds) {
      if (input.actor?.id && input.actor.id === memberId) continue;
      const decrypted = await this.getDecryptedMemberSecret(memberId);
      if (!decrypted?.member.webhookUrl || !decrypted.member.webhookEnabled) continue;
      if (input.event !== "escalated" && !decrypted.member.webhookEvents.includes(input.event)) continue;
      const payload = {
        event: input.event,
        timestamp: new Date().toISOString(),
        actor: input.actor,
        recipient: toActorRef(decrypted.member)!,
        record: recordSnapshot(input.note),
        ...(input.comment ? { comment: input.comment } : {}),
        ...(input.changes ? { changes: input.changes } : {}),
      };
      const deliveryId = await this.beginDelivery({
        targetType: "member",
        targetId: decrypted.member.id,
        targetName: decrypted.member.name,
        targetUrl: decrypted.member.webhookUrl,
        event: input.event,
        recordId: input.note.id,
        payload,
        eventId,
        route: routes.get(memberId) ?? "assignee",
      });
      await this.processDelivery(deliveryId);
    }
  }

  private fireRouting(input: {
    event: RoutingEvent;
    note: BoardNote;
    actor: ActorRef | null;
    comment?: string;
    changes?: Record<string, unknown>;
    noticeEvent?: NoteNotice["event"];
  }): void {
    if (this.recordWebhooksSuppressed()) return;
    const eventId = randomUUID();
    this.fireNotice({
      id: input.note.id,
      event: input.noticeEvent ?? (input.note.status === "done" ? "done" : input.event === "created" ? "created" : "updated"),
      title: input.note.title,
      status: input.note.status,
      for: input.note.audience,
      project: input.note.project,
    }, eventId);
    this.enqueueNotify(() => this.routeMemberWebhooks({ ...input, eventId }));
  }

  private async resolveWatchList(raw: string[] | string | undefined, fallback: string[] = []): Promise<string[]> {
    if (raw === undefined) return fallback;
    const tokens = parseWatchList(raw);
    const ids: string[] = [];
    for (const token of tokens) {
      const member = await this.findMember(token);
      const id = member?.id ?? token;
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  private async resolveOwnership(input: {
    callerId?: string | null;
    caller?: string | null;
    assignedToId?: string | null;
    assignedTo?: string | null;
    claimedBy?: string | null;
    audience?: string | null;
    actor: ActorRef | null;
    existing?: BoardNote;
    isCreate?: boolean;
  }): Promise<{ callerId: string; assignedToId: string; claimedBy: string; audienceHint: string }> {
    let callerId = input.existing?.callerId ?? "";
    if (input.callerId !== undefined) callerId = (input.callerId ?? "").trim();
    else if (input.caller !== undefined) {
      callerId = await this.resolveMemberId(input.caller);
      if ((input.caller ?? "").trim() && !callerId) throw notFoundError(`Directory member not found: ${input.caller}`);
    }
    else if (input.isCreate && input.actor?.id) callerId = input.actor.id;

    let assignedToId = input.existing?.assignedToId ?? "";
    if (input.assignedToId !== undefined) assignedToId = (input.assignedToId ?? "").trim();
    else if (input.assignedTo !== undefined) {
      assignedToId = await this.resolveMemberId(input.assignedTo);
      if ((input.assignedTo ?? "").trim() && !assignedToId) throw notFoundError(`Directory member not found: ${input.assignedTo}`);
    }
    else if (input.claimedBy !== undefined && (input.claimedBy ?? "").trim()) {
      assignedToId = (await this.resolveMemberId(input.claimedBy ?? "")) || assignedToId;
    }

    let audienceHint = (input.audience ?? "").trim();
    if (!assignedToId && audienceHint) {
      const asMember = await this.findMember(audienceHint);
      if (asMember) {
        assignedToId = asMember.id;
        audienceHint = "";
      }
    }

    let claimedBy = input.existing?.claimedBy ?? "";
    if (input.claimedBy !== undefined) {
      const rawClaimed = (input.claimedBy ?? "").trim().slice(0, 80);
      if (!rawClaimed) {
        claimedBy = "";
      } else {
        const member = await this.findMember(rawClaimed);
        if (!member) {
          const handle = normalizeHandle(rawClaimed);
          const elsewhere = await this.db.query<{ id: string }>(
            `select id from directory_members
              where id = $1 or lower(handle) = lower($2) or lower(name) = lower($1)
              limit 1`,
            [rawClaimed, handle || rawClaimed],
          );
          if (elsewhere.rows[0]) throw notFoundError(`Directory member not found: ${rawClaimed}`);
          claimedBy = rawClaimed;
        } else {
          claimedBy = member.name;
          if (!assignedToId) assignedToId = member.id;
        }
      }
    }
    if (assignedToId) {
      const member = await this.getMemberById(assignedToId);
      if (member && !claimedBy) claimedBy = member.name;
      if (member && input.assignedToId !== undefined) claimedBy = member.name;
      if (member && input.assignedTo !== undefined) claimedBy = member.name;
    }
    if (!assignedToId && input.assignedToId !== undefined && input.claimedBy === undefined) claimedBy = "";
    if (!assignedToId && input.assignedTo !== undefined && !(input.assignedTo ?? "").trim() && input.claimedBy === undefined) {
      claimedBy = "";
    }
    if (input.assignedTo === null || input.assignedToId === null) {
      assignedToId = "";
      if (input.claimedBy === undefined) claimedBy = "";
    }

    return { callerId, assignedToId, claimedBy: claimedBy.slice(0, 80), audienceHint };
  }

  // ---- Board Notes ----

  async listAllNotes(includeTrashed = false): Promise<BoardNote[]> {
    const space = this.scopedSpace();
    const sql = includeTrashed
      ? space
        ? "select * from board_notes where space_id = $1 order by pinned desc, updated_at desc"
        : "select * from board_notes order by pinned desc, updated_at desc"
      : space
        ? "select * from board_notes where space_id = $1 and trashed_at is null order by pinned desc, updated_at desc"
        : "select * from board_notes where trashed_at is null order by pinned desc, updated_at desc";
    const res = await this.db.query<NoteRow>(sql, space ? [space] : []);
    return this.hydrateMany(res.rows);
  }

  async listNotesPage(input: {
    includeTrashed?: boolean;
    cursor?: string;
    limit?: number;
  } = {}): Promise<{ notes: BoardNote[]; nextCursor: string | null }> {
    const space = this.scopedSpace() ?? this.spaceId();
    const limit = clampPageLimit(input.limit, 50, 100);
    const cursor = decodePageCursor(input.cursor, space);
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (this.scopedSpace()) {
      params.push(space);
      clauses.push(`space_id = $${params.length}`);
    }
    if (!input.includeTrashed) clauses.push("trashed_at is null");
    if (cursor) {
      params.push(cursor.extra === "1", cursor.at, cursor.id);
      const pinnedIdx = params.length - 2;
      const atIdx = params.length - 1;
      const idIdx = params.length;
      clauses.push(`(
        pinned < $${pinnedIdx}
        or (pinned = $${pinnedIdx} and updated_at < $${atIdx})
        or (pinned = $${pinnedIdx} and updated_at = $${atIdx} and id < $${idIdx})
      )`);
    }
    params.push(limit + 1);
    const where = clauses.length ? `where ${clauses.join(" and ")}` : "";
    const res = await this.db.query<NoteRow>(
      `select * from board_notes ${where} order by pinned desc, updated_at desc, id desc limit $${params.length}`,
      params,
    );
    const extra = res.rows.length > limit;
    const rows = extra ? res.rows.slice(0, limit) : res.rows;
    const notes = await this.hydrateMany(rows);
    const last = rows[rows.length - 1];
    return {
      notes,
      nextCursor: extra && last
        ? encodePageCursor({
          v: 1,
          space,
          id: last.id,
          at: iso(last.updated_at),
          extra: last.pinned ? "1" : "0",
        })
        : null,
    };
  }

  async getNoteById(id: string): Promise<BoardNote | null> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<NoteRow>("select * from board_notes where id = $1 and space_id = $2 limit 1", [id, space])
      : await this.db.query<NoteRow>("select * from board_notes where id = $1 limit 1", [id]);
    return res.rows[0] ? this.hydrate(res.rows[0]) : null;
  }

  async createNote(input: NoteWriteInput): Promise<BoardNote> {
    const title = input.title.trim().slice(0, 200);
    if (!title) throw new Error("Title is required");
    const body = (input.body ?? "").slice(0, 100_000);
    if (input.project?.trim()) {
      const requested = input.project.trim();
      const found = await this.findProject(requested);
      if (!found && (/^[a-z]+-/.test(requested) || requested.includes("-iso"))) {
        throw notFoundError(`Project not found: ${requested}`);
      }
    }
    const project = await this.resolveProjectName(input.project);
    const projectRow = await this.findProject(project);
    const folder = (input.folder ?? "Notes").trim().slice(0, 80) || "Notes";
    const source = (input.source ?? "").trim().slice(0, 80);
    const tags = normalizeTags(input.tags ?? []);
    const actor = await this.resolveActor({ ...input, source });

    const ownership = await this.resolveOwnership({
      callerId: input.callerId,
      caller: input.caller,
      assignedToId: input.assignedToId,
      assignedTo: input.assignedTo,
      claimedBy: input.claimedBy,
      audience: input.audience,
      actor,
      isCreate: true,
    });

    if (ownership.assignedToId && !(await this.getMemberById(ownership.assignedToId))) {
      throw notFoundError(`Directory member not found: ${ownership.assignedToId}`);
    }
    if (ownership.callerId && !(await this.getMemberById(ownership.callerId))) {
      throw notFoundError(`Directory member not found: ${ownership.callerId}`);
    }
    if (input.groupId?.trim()) {
      const groupRef = await this.findGroup(input.groupId.trim());
      if (!groupRef) throw notFoundError(`Assignment group not found: ${input.groupId}`);
    }
    const group = await this.resolveOptionalGroup(ownership.audienceHint || input.audience, input.groupId);
    const audience = group.name;
    const watchList = await this.resolveWatchList(input.watchList, []);
    for (const watcher of watchList) {
      if (!(await this.getMemberById(watcher))) throw notFoundError(`Directory member not found: ${watcher}`);
    }

    const isHandoff =
      input.kind === "handoff" ||
      folder.toLowerCase() === "handoff" ||
      tags.includes("handoff");
    if (isHandoff && !audience && !ownership.assignedToId) {
      throw new Error("A handoff requires an Assigned To member or an optional assignment group.");
    }

    const kind: NoteKind = isHandoff ? "handoff" : input.kind === "task" ? "task" : "note";
    const status: NoteStatus =
      input.status ?? (kind === "note" ? "" : "open");
    const priority = normalizePriority(input.priority);
    const dueAt = parseIsoTimestamp(input.dueAt, "due_at");
    const slaAt = parseIsoTimestamp(input.slaAt, "sla_at");
    input.scopeGuard?.({ project, tags, audience });

    const id = input.id?.trim() || randomUUID();
    const parentId = await this.resolveParentId(id, input.parentId);
    const callerSnap = await this.callerSnapshot(ownership.callerId);
    const res = await this.db.query<NoteRow>(
      `insert into board_notes
         (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by,
          caller_id, caller_name, caller_handle, caller_kind, assigned_to_id, watch_list, group_id, pinned, daily_on, parent_id, due_at, sla_at, space_id, project_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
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
        ownership.claimedBy,
        ownership.callerId || null,
        callerSnap.name,
        callerSnap.handle,
        callerSnap.kind,
        ownership.assignedToId || null,
        serializeWatchList(watchList),
        group.id || null,
        Boolean(input.pinned),
        input.dailyOn || null,
        parentId || null,
        dueAt,
        slaAt,
        this.spaceId(),
        projectRow?.id ?? null,
      ],
    );
    let note = await this.hydrate(res.rows[0]);
    await this.recordActivity({
      recordId: note.id,
      kind: "created",
      actor,
      summary: `Created ${note.kind} "${note.title || "Untitled"}"`,
      body: note.body.slice(0, 2000),
      metadata: { status: note.status, assigned_to_id: note.assignedToId, group_id: note.groupId },
    });
    if (input.blockedBy?.length) {
      for (const blocker of input.blockedBy) {
        await this.linkRecords(note.id, blocker, "blocked_by", { ...input, bumpVersion: false });
      }
    }
    if (input.relatedTo?.length) {
      for (const related of input.relatedTo) {
        await this.linkRecords(note.id, related, "related_to", { ...input, bumpVersion: false });
      }
    }
    await this.syncRecordWatchers(note.id, watchList);
    note = (await this.getNoteById(note.id)) ?? note;
    await this.recordChange(note, "created");
    this.fireRouting({
      event: "created",
      note,
      actor,
      noticeEvent: "created",
    });
    this.emitChange("board", note.id);
    this.emitChange("record_updated", note.id);
    return note;
  }

  async updateNote(id: string, patch: NotePatchInput): Promise<BoardNote> {
    const result = await this.db.withTransaction(() => this.updateNoteInTx(id, patch));
    this.routeNoteUpdate(result);
    return result.note;
  }

  private async updateNoteInTx(id: string, patch: NotePatchInput): Promise<{
    note: BoardNote;
    existing: BoardNote;
    actor: ActorRef | null;
    patch: NotePatchInput;
    assignedChanged: boolean;
    reopened: boolean;
    closed: boolean;
    blocked: boolean;
    statusChanged: boolean;
    bodyChanged: boolean;
  }> {
    const existing = await this.getNoteById(id);
    if (!existing) throw notFoundError(`Note not found: ${id}`);
    const actor = await this.resolveActor(patch);

    const title = patch.title !== undefined ? patch.title.trim().slice(0, 200) : existing.title;
    if (!title) throw new Error("Title cannot be empty");
    let body = patch.body !== undefined ? patch.body.slice(0, 100_000) : existing.body;
    if (patch.comment?.trim()) {
      const addition = patch.comment.trim();
      body = body.trim() ? `${body.trimEnd()}\n\n${addition}` : addition;
    }
    const project = patch.project !== undefined ? await this.resolveProjectName(patch.project) : existing.project;
    const projectRow = await this.findProject(project);
    const folder = patch.folder !== undefined ? patch.folder.trim().slice(0, 80) || "Notes" : existing.folder;
    const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags;
    const kind = patch.kind ?? existing.kind;
    const status = patch.status !== undefined ? normalizeStatus(patch.status) || (patch.status === "" ? "" : existing.status) : existing.status;
    const priority = patch.priority !== undefined ? normalizePriority(patch.priority) : existing.priority;
    const pinned = patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned;

    const ownership = await this.resolveOwnership({
      callerId: patch.callerId,
      caller: patch.caller,
      assignedToId: patch.assignedToId,
      assignedTo: patch.assignedTo,
      claimedBy: patch.claimedBy,
      audience: patch.audience,
      actor,
      existing,
    });

    let audience = existing.audience;
    let groupId = existing.groupId;
    if (patch.audience !== undefined || patch.groupId !== undefined) {
      const group = await this.resolveOptionalGroup(
        patch.audience !== undefined ? ownership.audienceHint || patch.audience : existing.audience,
        patch.groupId === null ? "" : patch.groupId ?? existing.groupId,
      );
      audience = patch.audience !== undefined || patch.groupId !== undefined ? group.name : existing.audience;
      groupId = group.id;
      if (patch.audience === "" && (patch.groupId === undefined || patch.groupId === null || patch.groupId === "")) {
        audience = "";
        groupId = "";
      }
    }

    if (ownership.assignedToId && !(await this.getMemberById(ownership.assignedToId))) {
      throw notFoundError(`Directory member not found: ${ownership.assignedToId}`);
    }
    if (ownership.callerId && !(await this.getMemberById(ownership.callerId))) {
      throw notFoundError(`Directory member not found: ${ownership.callerId}`);
    }
    const watchList = await this.resolveWatchList(patch.watchList, existing.watchList);
    for (const watcher of watchList) {
      if (!(await this.getMemberById(watcher))) throw notFoundError(`Directory member not found: ${watcher}`);
    }
    const parentId = patch.parentId !== undefined ? await this.resolveParentId(id, patch.parentId) : existing.parentId;
    const dueAt = patch.dueAt !== undefined ? parseIsoTimestamp(patch.dueAt, "due_at") : existing.dueAt || null;
    const slaAt = patch.slaAt !== undefined ? parseIsoTimestamp(patch.slaAt, "sla_at") : existing.slaAt || null;
    const dueChanged = (dueAt || "") !== (existing.dueAt || "");
    const slaChanged = (slaAt || "") !== (existing.slaAt || "");

    const callerSnap = await this.callerSnapshot(ownership.callerId);
    patch.scopeGuard?.({ project, tags, audience });
    const res = await this.db.withTransaction(async (tx) => tx.query<NoteRow>(
      `update board_notes
       set title = $2, body = $3, project = $4, folder = $5, tags = $6,
           audience = $7, kind = $8, status = $9, priority = $10, claimed_by = $11, pinned = $12,
           caller_id = $13, caller_name = $14, caller_handle = $15, caller_kind = $16,
           assigned_to_id = $17, watch_list = $18, group_id = $19,
           parent_id = $20, due_at = $21, sla_at = $22,
           due_escalated_at = case when $23 then null else due_escalated_at end,
           sla_escalated_at = case when $24 then null else sla_escalated_at end,
           project_id = $26,
           updated_at = now(),
           version = version + 1
       where id = $1
         and space_id = $25
         and version < 2147483647
         and ($27::int is null or version = $27)
       returning *`,
      [
        id,
        title,
        body,
        project,
        folder,
        tags.join(","),
        audience,
        kind,
        status,
        priority,
        ownership.claimedBy,
        pinned,
        ownership.callerId || null,
        callerSnap.name,
        callerSnap.handle,
        callerSnap.kind,
        ownership.assignedToId || null,
        serializeWatchList(watchList),
        groupId || null,
        parentId || null,
        dueAt,
        slaAt,
        dueChanged,
        slaChanged,
        this.spaceId(),
        projectRow?.id ?? null,
        patch.expectedVersion ?? null,
      ],
    ));
    if (!res.rows[0]) {
      const current = await this.getNoteById(id);
      if (!current) throw notFoundError(`Note not found: ${id}`);
      throw new VersionConflictError(current, current.version);
    }
    await this.syncRecordWatchers(id, watchList);
    let note = await this.hydrate(res.rows[0]);

    const assignedChanged = note.assignedToId !== existing.assignedToId;
    const reopened = existing.status === "done" && note.status !== "done" && note.status !== "blocked";
    const closed = note.status === "done" && existing.status !== "done";
    const blocked = note.status === "blocked" && existing.status !== "blocked";
    const statusChanged = note.status !== existing.status;
    const bodyChanged = body !== existing.body;
    const priorityChanged = note.priority !== existing.priority;
    const watchChanged = serializeWatchList(note.watchList) !== serializeWatchList(existing.watchList);
    await this.recordNoteUpdateActivities({
      existing,
      note,
      actor,
      patch,
      assignedChanged,
      reopened,
      statusChanged,
      priorityChanged,
      watchChanged,
      bodyChanged,
    });
    if (parentId !== existing.parentId) {
      await this.recordActivity({
        recordId: note.id,
        kind: "parent_changed",
        actor,
        summary: parentId ? `Parent set to ${parentId}` : "Parent cleared",
        metadata: { from: existing.parentId, to: parentId },
      });
    }
    if (dueChanged || slaChanged) {
      await this.recordActivity({
        recordId: note.id,
        kind: "due_changed",
        actor,
        summary: dueChanged
          ? `Due date ${dueAt ? `set to ${dueAt}` : "cleared"}`
          : `SLA ${slaAt ? `set to ${slaAt}` : "cleared"}`,
        metadata: { due_at: dueAt, sla_at: slaAt },
      });
    }
    const linkActor = { ...patch, expectedVersion: undefined };
    if (patch.blockedBy) {
      await this.replaceLinks(note.id, "blocked_by", patch.blockedBy, linkActor);
    }
    if (patch.relatedTo) {
      await this.replaceLinks(note.id, "related_to", patch.relatedTo, linkActor);
    }
    if (closed) {
      await this.notifyDependentsOfResolution(note, actor);
    }
    note = (await this.getNoteById(note.id)) ?? note;

    await this.recordChange(note, "updated");
    return { note, existing, actor, patch, assignedChanged, reopened, closed, blocked, statusChanged, bodyChanged };
  }

  private routeNoteUpdate(result: {
    note: BoardNote;
    existing: BoardNote;
    actor: ActorRef | null;
    patch: NotePatchInput;
    assignedChanged: boolean;
    reopened: boolean;
    closed: boolean;
    blocked: boolean;
    statusChanged: boolean;
    bodyChanged: boolean;
  }): void {
    const { note, existing, actor, patch, assignedChanged, reopened, closed, blocked, statusChanged, bodyChanged } = result;
    let event: RoutingEvent = "status_changed";
    if (reopened) event = "reopened";
    else if (assignedChanged && existing.assignedToId) event = "reassigned";
    else if (assignedChanged) event = "assigned";
    else if (closed) event = "closed";
    else if (blocked) event = "blocked";
    else if (patch.comment?.trim()) event = "comment";
    else if (bodyChanged) event = "work_note";
    else if (statusChanged) event = "status_changed";
    else event = "work_note";

    if (assignedChanged || reopened || closed || blocked || statusChanged || bodyChanged || patch.comment) {
      this.fireRouting({
        event: reopened ? "reopened" : event,
        note,
        actor,
        comment: patch.comment,
        changes: {
          status: statusChanged ? { from: existing.status, to: note.status } : undefined,
          assigned_to_id: assignedChanged ? { from: existing.assignedToId, to: note.assignedToId } : undefined,
        },
        noticeEvent: note.status === "done" ? "done" : "updated",
      });
      if (reopened && assignedChanged) {
        this.fireRouting({
          event: existing.assignedToId ? "reassigned" : "assigned",
          note,
          actor,
          noticeEvent: "updated",
        });
      }
    } else {
      this.fireNotice({
        id: note.id,
        event: note.status === "done" ? "done" : "updated",
        title: note.title,
        status: note.status,
        for: note.audience,
        project: note.project,
      });
    }
    this.emitChange("board", note.id);
    this.emitChange("record_updated", note.id);
  }

  async appendToNote(id: string, text: string, actor?: MutationActorInput & { expectedVersion?: number }): Promise<BoardNote> {
    const existing = await this.getNoteById(id);
    if (!existing) throw notFoundError(`Note not found: ${id}`);
    const addition = text.trim();
    if (!addition) throw new Error("Text to append is required");
    return this.updateNote(id, { comment: addition, ...actor });
  }

  async openDailyNote(day?: string, source = ""): Promise<{ note: BoardNote; created: boolean }> {
    const targetDay = day && /^\d{4}-\d{2}-\d{2}$/.test(day.trim()) ? day.trim() : todayKey();
    const res = await this.db.query<NoteRow>(
      "select * from board_notes where daily_on = $1 and trashed_at is null and space_id = $2 limit 1",
      [targetDay, this.spaceId()],
    );
    if (res.rows[0]) {
      return { note: await this.hydrate(res.rows[0]), created: false };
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

  async trashNote(id: string, actorInput?: MutationActorInput & { expectedVersion?: number }): Promise<BoardNote> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<NoteRow>(
          `update board_notes
              set trashed_at = now(), updated_at = now(), version = version + 1
            where id = $1
              and space_id = $2
              and version < 2147483647
              and ($3::int is null or version = $3)
            returning *`,
          [id, space, actorInput?.expectedVersion ?? null],
        )
      : await this.db.query<NoteRow>(
          `update board_notes
              set trashed_at = now(), updated_at = now(), version = version + 1
            where id = $1
              and version < 2147483647
              and ($2::int is null or version = $2)
            returning *`,
          [id, actorInput?.expectedVersion ?? null],
        );
    if (!res.rows[0]) {
      const current = await this.getNoteById(id);
      if (!current) throw notFoundError(`Note not found: ${id}`);
      throw new VersionConflictError(current, current.version);
    }
    const note = await this.hydrate(res.rows[0]);
    const actor = actorInput ? await this.resolveActor(actorInput) : null;
    await this.recordActivity({
      recordId: note.id,
      kind: "archived",
      actor,
      summary: `Archived "${note.title || "Untitled"}"`,
    });
    await this.recordChange(note, "trashed");
    this.emitChange("board", note.id);
    this.emitChange("record_updated", note.id);
    return note;
  }

  async restoreNote(id: string, actorInput?: MutationActorInput & { expectedVersion?: number }): Promise<BoardNote> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<NoteRow>(
          `update board_notes
              set trashed_at = null, updated_at = now(), version = version + 1
            where id = $1
              and space_id = $2
              and version < 2147483647
              and ($3::int is null or version = $3)
            returning *`,
          [id, space, actorInput?.expectedVersion ?? null],
        )
      : await this.db.query<NoteRow>(
          `update board_notes
              set trashed_at = null, updated_at = now(), version = version + 1
            where id = $1
              and version < 2147483647
              and ($2::int is null or version = $2)
            returning *`,
          [id, actorInput?.expectedVersion ?? null],
        );
    if (!res.rows[0]) {
      const current = await this.getNoteById(id);
      if (!current) throw notFoundError(`Note not found: ${id}`);
      throw new VersionConflictError(current, current.version);
    }
    const note = await this.hydrate(res.rows[0]);
    const actor = actorInput ? await this.resolveActor(actorInput) : null;
    await this.recordActivity({
      recordId: note.id,
      kind: "restored",
      actor,
      summary: `Restored "${note.title || "Untitled"}"`,
    });
    await this.recordChange(note, "restored");
    this.emitChange("board", note.id);
    this.emitChange("record_updated", note.id);
    return note;
  }

  async claimNote(
    id: string,
    input: MutationActorInput & { expectedVersion?: number; assignedTo?: string; assignedToId?: string; claimedBy?: string } = {},
  ): Promise<BoardNote> {
    const existing = await this.getNoteById(id);
    if (!existing) throw notFoundError(`Note not found: ${id}`);
    if (input.expectedVersion != null && input.expectedVersion !== existing.version) {
      throw new VersionConflictError(existing, existing.version);
    }
    const actor = await this.resolveActor(input);
    const claimer = (input.claimedBy || input.actor || actor?.name || actor?.handle || "agent").trim().slice(0, 80);
    const actorId = actor?.id ?? "";
    const assignedToId =
      input.assignedToId !== undefined
        ? String(input.assignedToId ?? "")
        : input.assignedTo
          ? await this.resolveMemberId(input.assignedTo)
          : actorId;
    const sameActor =
      existing.status === "claimed" &&
      ((existing.claimedBy && (existing.claimedBy === claimer || existing.claimedBy === actor?.handle)) ||
        (actorId && existing.assignedToId === actorId));
    if (sameActor) return existing;

    const res = await this.db.query<NoteRow>(
      `update board_notes
          set status = 'claimed',
              claimed_by = $2,
              assigned_to_id = case when $3 <> '' then $3 else assigned_to_id end,
              updated_at = now(),
              version = version + 1
        where id = $1
          and trashed_at is null
          and status <> 'done'
          and space_id = $6
          and version < 2147483647
          and (coalesce(claimed_by, '') = '' or claimed_by = $2 or ($4 <> '' and assigned_to_id = $4))
          and ($5::int is null or version = $5)
        returning *`,
      [id, claimer, assignedToId, actorId, input.expectedVersion ?? null, this.spaceId()],
    );
    if (!res.rows[0]) {
      const current = await this.getNoteById(id);
      if (!current) throw notFoundError(`Note not found: ${id}`);
      throw new VersionConflictError(current, current.version);
    }
    let note = await this.hydrate(res.rows[0]);
    await this.recordActivity({
      recordId: note.id,
      kind: "status_changed",
      actor,
      summary: `Claimed by ${claimer}`,
      metadata: { status: note.status, claimed_by: note.claimedBy, assigned_to_id: note.assignedToId },
    });
    this.fireRouting({
      event: existing.assignedToId && existing.assignedToId !== note.assignedToId ? "reassigned" : "assigned",
      note,
      actor,
      noticeEvent: "updated",
    });
    await this.recordChange(note, "updated");
    this.emitChange("board", note.id);
    this.emitChange("record_updated", note.id);
    note = (await this.getNoteById(note.id)) ?? note;
    return note;
  }

  async addWatcher(id: string, memberIdOrHandle: string, actor?: MutationActorInput & { expectedVersion?: number }): Promise<BoardNote> {
    const existing = await this.getNoteById(id);
    if (!existing) throw new ScopeError(NOT_FOUND, 404, -32004);
    const member = await this.findMember(memberIdOrHandle);
    if (!member) throw new ScopeError(NOT_FOUND, 404, -32004);
    if (existing.watchList.includes(member.id)) return existing;
    return this.updateNote(id, { watchList: [...existing.watchList, member.id], ...actor });
  }

  async removeWatcher(id: string, memberIdOrHandle: string, actor?: MutationActorInput & { expectedVersion?: number }): Promise<BoardNote> {
    const existing = await this.getNoteById(id);
    if (!existing) throw notFoundError(`Note not found: ${id}`);
    const member = await this.findMember(memberIdOrHandle);
    const targetId = member?.id ?? memberIdOrHandle.trim();
    return this.updateNote(id, {
      watchList: existing.watchList.filter((item) => item !== targetId),
      ...actor,
    });
  }

  async addComment(
    id: string,
    text: string,
    actor?: MutationActorInput,
    kind: "comment" | "work_note" = "comment",
  ): Promise<BoardNote> {
    const note = await this.appendToNote(id, text, actor);
    return note;
  }

  async listActivity(recordId: string, input: { cursor?: string; limit?: number } = {}): Promise<RecordActivity[]> {
    const page = await this.listActivityPage(recordId, input);
    return page.activity;
  }

  async listActivityPage(recordId: string, input: { cursor?: string; limit?: number } = {}): Promise<{
    activity: RecordActivity[];
    nextCursor: string | null;
  }> {
    const note = await this.getNoteById(recordId);
    if (!note) throw notFoundError(`Note not found: ${recordId}`);
    const space = this.spaceId();
    const paginate = Boolean(input.cursor || input.limit);
    const limit = paginate ? clampPageLimit(input.limit, 50, 100) : 0;
    const cursor = decodePageCursor(input.cursor, space);
    const params: unknown[] = [recordId, space];
    let cursorSql = "";
    if (cursor) {
      params.push(cursor.at, cursor.id);
      cursorSql = ` and (created_at > $3 or (created_at = $3 and id > $4))`;
    }
    const limitSql = paginate ? ` limit ${limit + 1}` : "";
    const res = await this.db.query<ActivityRow>(
      `select * from record_activities where record_id = $1 and space_id = $2${cursorSql} order by created_at asc, id asc${limitSql}`,
      params,
    );
    if (res.rows.length === 0 && !cursor) {
      return {
        activity: [
          {
            id: `legacy-${note.id}`,
            recordId: note.id,
            kind: "created",
            actorId: note.callerId,
            actorName: note.caller?.name || note.source || "Unknown",
            actorHandle: note.caller?.handle || "",
            summary: `Created ${note.kind} "${note.title || "Untitled"}"`,
            body: "",
            metadata: { legacy: true },
            createdAt: note.createdAt,
          },
        ],
        nextCursor: null,
      };
    }
    const extra = paginate && res.rows.length > limit;
    const rows = extra ? res.rows.slice(0, limit) : res.rows;
    const last = rows[rows.length - 1];
    return {
      activity: rows.map(toActivity),
      nextCursor: extra && last
        ? encodePageCursor({ v: 1, space, id: last.id, at: iso(last.created_at) })
        : null,
    };
  }

  async listDeliveries(filters: {
    ok?: boolean;
    status?: string;
    targetType?: string;
    targetId?: string;
    event?: string;
    recordId?: string;
    limit?: number;
    cursor?: string;
  } = {}): Promise<WebhookDelivery[]> {
    const page = await this.listDeliveriesPage(filters);
    return page.deliveries;
  }

  async listDeliveriesPage(filters: {
    ok?: boolean;
    status?: string;
    targetType?: string;
    targetId?: string;
    event?: string;
    recordId?: string;
    limit?: number;
    cursor?: string;
  } = {}): Promise<{ deliveries: WebhookDelivery[]; nextCursor: string | null }> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.ok !== undefined) {
      params.push(filters.ok);
      clauses.push(`ok = $${params.length}`);
    }
    if (filters.status?.trim()) {
      params.push(filters.status.trim());
      clauses.push(`status = $${params.length}`);
    }
    if (filters.targetType?.trim()) {
      params.push(filters.targetType.trim());
      clauses.push(`target_type = $${params.length}`);
    }
    if (filters.targetId?.trim()) {
      params.push(filters.targetId.trim());
      clauses.push(`target_id = $${params.length}`);
    }
    if (filters.event?.trim()) {
      params.push(filters.event.trim());
      clauses.push(`event = $${params.length}`);
    }
    if (filters.recordId?.trim()) {
      params.push(filters.recordId.trim());
      clauses.push(`record_id = $${params.length}`);
    }
    const space = this.scopedSpace() ?? this.spaceId();
    if (this.scopedSpace()) {
      params.push(space);
      clauses.push(`space_id = $${params.length}`);
    }
    const cursor = decodePageCursor(filters.cursor, space);
    if (cursor) {
      params.push(cursor.at, cursor.id);
      clauses.push(`(created_at < $${params.length - 1} or (created_at = $${params.length - 1} and id < $${params.length}))`);
    }
    const paginate = Boolean(filters.cursor || filters.limit);
    const limit = paginate ? clampPageLimit(filters.limit, 50, 100) : Math.min(Math.max(filters.limit ?? 100, 1), 500);
    params.push(paginate ? limit + 1 : limit);
    const where = clauses.length ? `where ${clauses.join(" and ")}` : "";
    const res = await this.db.query<DeliveryRow>(
      `select * from webhook_deliveries ${where} order by created_at desc, id desc limit $${params.length}`,
      params,
    );
    const extra = paginate && res.rows.length > limit;
    const rows = extra ? res.rows.slice(0, limit) : res.rows;
    const liveMemberIds = new Set((await this.listMembers()).map((member) => member.id));
    const deliveries = await Promise.all(rows.map((row) => this.flagDelivery(toDelivery(row), liveMemberIds)));
    const last = rows[rows.length - 1];
    return {
      deliveries,
      nextCursor: extra && last
        ? encodePageCursor({ v: 1, space, id: last.id, at: iso(last.created_at) })
        : null,
    };
  }

  async getDelivery(id: string): Promise<WebhookDelivery | null> {
    const space = this.scopedSpace();
    const res = space
      ? await this.db.query<DeliveryRow>("select * from webhook_deliveries where id = $1 and space_id = $2 limit 1", [id, space])
      : await this.db.query<DeliveryRow>("select * from webhook_deliveries where id = $1 limit 1", [id]);
    return res.rows[0] ? this.flagDelivery(toDelivery(res.rows[0])) : null;
  }

  async retryDelivery(id: string): Promise<WebhookDelivery> {
    const existing = await this.getDelivery(id);
    if (!existing) throw notFoundError(`Webhook delivery not found: ${id}`);
    await this.db.query(
      `update webhook_deliveries
       set status = 'pending', next_attempt_at = now(), dead_reason = '', ok = false
       where id = $1 and space_id = $2`,
      [id, this.spaceId()],
    );
    await this.processDelivery(id, { immediateRetries: true, force: true });
    const updated = await this.getDelivery(id);
    if (!updated) throw notFoundError(`Webhook delivery not found: ${id}`);
    return updated;
  }

  async replayFailedDeliveries(targetId?: string): Promise<WebhookDelivery[]> {
    const deliveries = await this.listDeliveries({
      status: "dead",
      targetId: targetId?.trim() || undefined,
      limit: 200,
    });
    const replayed: WebhookDelivery[] = [];
    for (const delivery of deliveries) {
      replayed.push(await this.retryDelivery(delivery.id));
    }
    return replayed;
  }

  async testGlobalWebhook(id: string): Promise<{ ok: boolean; status?: number; latencyMs: number; text: string }> {
    const hook = await this.getDecryptedHook(id);
    if (!hook) return { ok: false, latencyMs: 0, text: "Webhook not found." };
    const listed = await this.listHooks();
    const record = listed.find((item) => item.id === id);
    const eventId = randomUUID();
    const payload = { test: true, source: "open-mcp", event_id: eventId };
    const deliveryId = await this.beginDelivery({
      targetType: "global",
      targetId: id,
      targetName: record?.name ?? "global",
      targetUrl: hook.url,
      event: "test",
      recordId: "",
      payload,
      eventId,
      route: "test",
      spaceId: record?.spaceId || DEFAULT_SPACE_ID,
    });
    await this.processDelivery(deliveryId, { immediateRetries: true });
    const updated = await this.getDelivery(deliveryId);
    return {
      ok: Boolean(updated?.ok),
      status: updated?.httpStatus ?? undefined,
      latencyMs: updated?.latencyMs ?? 0,
      text: updated?.ok
        ? `Webhook responded with HTTP ${updated.httpStatus} in ${updated.latencyMs}ms.`
        : updated?.errorMessage || "Webhook request failed.",
    };
  }

  private async beginDelivery(input: {
    targetType: WebhookTargetType;
    targetId: string;
    targetName: string;
    targetUrl: string;
    event: string;
    recordId: string;
    payload: unknown;
    eventId?: string;
    route?: string;
    spaceId?: string;
  }): Promise<string> {
    const id = randomUUID();
    const eventId = input.eventId?.trim() || randomUUID();
    const recordSpace = input.recordId ? await this.recordSpaceId(input.recordId) : null;
    const space = await this.resolveSpace(input.spaceId || recordSpace || this.spaceId());
    const settings = await this.getSettings();
    const confined = await this.confineHookPayload(input.payload, space.id, input.recordId, input.targetType, input.targetId, input.route);
    const enriched = enrichSpacePayload(confined, space, settings.publicUrl, recordSpace === space.id ? input.recordId : "");
    const payload = { ...enriched, delivery_id: id, event_id: eventId };
    await this.db.query(
      `insert into webhook_deliveries
         (id, event_id, target_type, target_id, target_name, target_url, event, record_id, payload_json,
          attempt_count, ok, status, route, next_attempt_at, space_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, false, 'pending', $10, now(), $11)`,
      [
        id,
        eventId.slice(0, 120),
        input.targetType,
        input.targetId.slice(0, 120),
        input.targetName.slice(0, 120),
        input.targetUrl.slice(0, 500),
        input.event.slice(0, 80),
        input.recordId.slice(0, 120),
        sanitizeWebhookPayload(payload).slice(0, 20_000),
        (input.route ?? "").slice(0, 40),
        space.id,
      ],
    );
    this.emitChange("deliveries", input.recordId || undefined);
    return id;
  }

  private async recordDeliveryAttempt(
    id: string,
    result: { ok: boolean; status?: number; latencyMs: number; text: string },
    attemptCount: number,
    extra: { status: WebhookDeliveryStatus; nextAttemptAt?: string | null; deadReason?: string } = {
      status: result.ok ? "delivered" : "dead",
    },
  ): Promise<void> {
    await this.db.query(
      `update webhook_deliveries
       set http_status = $2, latency_ms = $3, ok = $4, error_message = $5,
           attempt_count = $6, last_attempt_at = now(), status = $7,
           next_attempt_at = $8, dead_reason = $9
       where id = $1`,
      [
        id,
        result.status ?? null,
        result.latencyMs,
        result.ok,
        result.ok ? "" : result.text.slice(0, 400),
        attemptCount,
        extra.status,
        extra.nextAttemptAt ?? null,
        extra.deadReason ?? "",
      ],
    );
  }

  private async expirePreviousSecret(
    table: "directory_members" | "assignment_groups" | "note_hooks",
    id: string,
    previousColumn: string,
    rotatedColumn: string,
    rotatedAt: string | Date | null | undefined,
  ): Promise<void> {
    if (!rotatedAt || signingOverlapActive(rotatedAt)) return;
    await this.db.query(
      `update ${table} set ${previousColumn} = '', ${rotatedColumn} = null where id = $1`,
      [id],
    );
  }

  private previousIfActive(previousEnc: string | undefined, rotatedAt: string | Date | null | undefined): string {
    if (!previousEnc || !signingOverlapActive(rotatedAt)) return "";
    try {
      return decryptHookBearer(previousEnc, this.hookSecret);
    } catch {
      return "";
    }
  }

  private async resolveDeliveryTarget(
    delivery: WebhookDelivery,
  ): Promise<{ url: string; bearer: string; signingSecret: string; previousSigningSecret: string; spaceId: string; enabled: boolean } | null> {
    if (delivery.targetType === "member" && delivery.targetId) {
      const res = await this.db.query<MemberRow>("select * from directory_members where id = $1 limit 1", [delivery.targetId]);
      const row = res.rows[0];
      if (!row?.webhook_url) return null;
      await this.expirePreviousSecret(
        "directory_members",
        row.id,
        "webhook_signing_secret_previous_encrypted",
        "webhook_signing_rotated_at",
        row.webhook_signing_rotated_at,
      );
      return {
        url: row.webhook_url,
        bearer: decryptHookBearer(row.webhook_secret_encrypted, this.hookSecret),
        signingSecret: decryptHookBearer(row.webhook_signing_secret_encrypted ?? "", this.hookSecret),
        previousSigningSecret: this.previousIfActive(row.webhook_signing_secret_previous_encrypted, row.webhook_signing_rotated_at),
        spaceId: row.space_id || DEFAULT_SPACE_ID,
        enabled: row.webhook_enabled !== false,
      };
    }
    if (delivery.targetType === "group" && delivery.targetId) {
      const group = await this.findGroup(delivery.targetId);
      if (!group?.webhook_url) return null;
      try {
        await this.expirePreviousSecret(
          "assignment_groups",
          group.id,
          "webhook_signing_secret_previous_enc",
          "webhook_signing_rotated_at",
          group.webhook_signing_rotated_at,
        );
        return {
          url: group.webhook_url,
          bearer: decryptHookBearer(group.webhook_bearer_enc, this.hookSecret),
          signingSecret: decryptHookBearer(group.webhook_signing_secret_enc ?? "", this.hookSecret),
          previousSigningSecret: this.previousIfActive(group.webhook_signing_secret_previous_enc, group.webhook_signing_rotated_at),
          spaceId: group.space_id || DEFAULT_SPACE_ID,
          enabled: group.webhook_enabled !== false,
        };
      } catch {
        return null;
      }
    }
    if (delivery.targetType === "global" && delivery.targetId && delivery.targetId !== "env") {
      const res = await this.db.query<HookRow>("select * from note_hooks where id = $1 limit 1", [delivery.targetId]);
      const row = res.rows[0];
      if (!row) return null;
      await this.expirePreviousSecret(
        "note_hooks",
        row.id,
        "signing_secret_previous_enc",
        "signing_rotated_at",
        row.signing_rotated_at,
      );
      return {
        url: row.url,
        bearer: decryptHookBearer(row.bearer_enc, this.hookSecret),
        signingSecret: decryptHookBearer(row.signing_secret_enc ?? "", this.hookSecret),
        previousSigningSecret: this.previousIfActive(row.signing_secret_previous_enc, row.signing_rotated_at),
        spaceId: row.space_id || DEFAULT_SPACE_ID,
        enabled: row.enabled !== false,
      };
    }
    if (delivery.targetUrl) {
      return {
        url: delivery.targetUrl,
        bearer: "",
        signingSecret: process.env.OPEN_MCP_WEBHOOK_SIGNING_SECRET?.trim() || "",
        previousSigningSecret: "",
        spaceId: DEFAULT_SPACE_ID,
        enabled: true,
      };
    }
    return null;
  }

  private async payloadForSend(delivery: WebhookDelivery): Promise<string> {
    try {
      const parsed = JSON.parse(delivery.payloadJson || "{}") as Record<string, unknown>;
      parsed.delivery_id = delivery.id;
      parsed.event_id = delivery.eventId || parsed.event_id || delivery.id;
      const space = await this.resolveSpace(delivery.spaceId);
      const settings = await this.getSettings();
      return JSON.stringify(enrichSpacePayload(parsed, space, settings.publicUrl, delivery.recordId));
    } catch {
      return JSON.stringify({ delivery_id: delivery.id, event_id: delivery.eventId || delivery.id });
    }
  }

  async processDelivery(
    id: string,
    options: { immediateRetries?: boolean; force?: boolean } = {},
  ): Promise<void> {
    if (this.inFlight.has(id)) return;
    this.inFlight.add(id);
    try {
      await this.processDeliveryLocked(id, options);
    } finally {
      this.inFlight.delete(id);
    }
  }

  private async processDeliveryLocked(
    id: string,
    options: { immediateRetries?: boolean; force?: boolean } = {},
  ): Promise<void> {
    const loaded = await this.db.query<DeliveryRow>("select * from webhook_deliveries where id = $1 limit 1", [id]);
    const delivery = loaded.rows[0] ? toDelivery(loaded.rows[0]) : null;
    if (!delivery) return;
    if (!options.force && (delivery.status === "delivered" || delivery.status === "dead" || delivery.status === "held")) return;
    if (!options.force && delivery.nextAttemptAt && Date.parse(delivery.nextAttemptAt) > Date.now() + 25) return;

    if (!options.force) {
      const earlier = await this.db.query<{ id: string }>(
        `select id from webhook_deliveries
         where target_type = $1 and target_id = $2 and id <> $3
           and status in ('pending', 'retrying')
           and created_at < $4
         limit 1`,
        [delivery.targetType, delivery.targetId, delivery.id, delivery.createdAt],
      );
      if (earlier.rows[0]) return;
    }

    const retry = await this.retryOptions();
    const createdAt = Date.parse(delivery.createdAt) || Date.now();
    if (!options.force && Date.now() - createdAt > retry.maxAgeMs) {
      await this.recordDeliveryAttempt(
        delivery.id,
        { ok: false, latencyMs: 0, text: delivery.errorMessage || "Delivery expired before it could be sent." },
        delivery.attemptCount,
        { status: "dead", deadReason: "max_age" },
      );
      return;
    }

    const destinationSpace = await this.destinationSpaceId(delivery);
    if (destinationSpace && destinationSpace !== (delivery.spaceId || DEFAULT_SPACE_ID)) {
      await this.recordDeliveryAttempt(
        delivery.id,
        { ok: false, latencyMs: 0, text: "Delivery Space does not match the destination hook Space." },
        delivery.attemptCount,
        { status: "dead", deadReason: "space_mismatch" },
      );
      return;
    }

    const resolved = await this.resolveDeliveryTarget(delivery);
    if (!resolved || !resolved.enabled) {
      await this.recordDeliveryAttempt(
        delivery.id,
        { ok: false, latencyMs: 0, text: "Webhook destination is missing or disabled." },
        delivery.attemptCount,
        { status: "dead", deadReason: "destination_unavailable" },
      );
      return;
    }
    if (resolved.spaceId !== (delivery.spaceId || DEFAULT_SPACE_ID)) {
      await this.recordDeliveryAttempt(
        delivery.id,
        { ok: false, latencyMs: 0, text: "Delivery Space does not match the destination hook Space." },
        delivery.attemptCount,
        { status: "dead", deadReason: "space_mismatch" },
      );
      return;
    }

    const settings = await this.getSettings();
    if (settings.revokeGrandfatheredLanHttp && isGrandfatheredLanHttpUrl(resolved.url, { allowLanHttp: false })) {
      await this.recordDeliveryAttempt(
        delivery.id,
        {
          ok: false,
          latencyMs: 0,
          text: "Grandfathered LAN HTTP delivery revoked. Enable LAN HTTP or switch the target to HTTPS/loopback.",
        },
        delivery.attemptCount,
        { status: "dead", deadReason: "grandfathered_lan_http_revoked" },
      );
      return;
    }

    const body = await this.payloadForSend(delivery);
    const result = await postWebhookJson(resolved.url, resolved.bearer, body, 8000, {
      signingSecret: resolved.signingSecret,
      previousSigningSecret: resolved.previousSigningSecret,
      deliveryId: delivery.id,
      eventId: delivery.eventId || delivery.id,
      event: delivery.event,
      urlPolicy: {
        grandfatherStoredLanHttp: !settings.revokeGrandfatheredLanHttp,
        allowLanHttp: settings.allowLanHttp,
        revokeGrandfatheredLanHttp: settings.revokeGrandfatheredLanHttp,
      },
    });
    const attemptCount = delivery.attemptCount + 1;
    if (result.ok) {
      await this.recordDeliveryAttempt(delivery.id, result, attemptCount, { status: "delivered" });
      this.emitChange("deliveries", delivery.recordId || undefined);
      return;
    }

    const retryable = shouldRetryWebhook(result);
    const underAttempts = attemptCount < retry.maxAttempts;
    const underAge = Date.now() - createdAt <= retry.maxAgeMs;
    if (retryable && underAttempts && underAge) {
      const delay = backoffWithJitter(attemptCount, retry.retryBaseMs);
      const next = new Date(Date.now() + delay).toISOString();
      await this.recordDeliveryAttempt(delivery.id, result, attemptCount, {
        status: "retrying",
        nextAttemptAt: next,
      });
      if (options.immediateRetries) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        await this.processDeliveryLocked(id, options);
      }
      this.emitChange("deliveries", delivery.recordId || undefined);
      return;
    }

    await this.recordDeliveryAttempt(delivery.id, result, attemptCount, {
      status: "dead",
      deadReason: !retryable ? "client_error" : !underAttempts ? "max_attempts" : "max_age",
    });
    this.emitChange("deliveries", delivery.recordId || undefined);
  }

  async processDueDeliveries(): Promise<void> {
    if (this.closed || this.queueRunning) return;
    this.queueRunning = true;
    try {
      await runAcrossSpaces(() => this.processDueDeliveriesLocked());
    } catch {
      // Database may already be closed during shutdown.
    } finally {
      this.queueRunning = false;
    }
  }

  private async processDueDeliveriesLocked(): Promise<void> {
      const spaces = await this.db.query<{ space_id: string }>(
        `select distinct coalesce(space_id, 'spc_default') as space_id
           from webhook_deliveries
          where status in ('pending', 'retrying')
            and (next_attempt_at is null or next_attempt_at <= now())
          order by space_id asc`,
      );
      const queues = new Map<string, string[]>();
      for (const space of spaces.rows) {
        const due = await this.db.query<{ id: string }>(
          `select id from webhook_deliveries
            where status in ('pending', 'retrying')
              and (next_attempt_at is null or next_attempt_at <= now())
              and coalesce(space_id, 'spc_default') = $1
            order by created_at asc
            limit 40`,
          [space.space_id],
        );
        queues.set(space.space_id, due.rows.map((row) => row.id));
      }
      let progressed = true;
      let taken = 0;
      while (progressed && taken < 40) {
        progressed = false;
        for (const ids of queues.values()) {
          const nextId = ids.shift();
          if (!nextId) continue;
          progressed = true;
          taken++;
          await this.processDelivery(nextId);
          if (taken >= 40) break;
        }
      }
  }

  async drainDueDeliveries(timeoutMs = 15_000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await this.processDueDeliveries();
      const pending = await this.db.query<{ count: string | number }>(
        `select count(*) as count from webhook_deliveries
         where status in ('pending', 'retrying')
           and (next_attempt_at is null or next_attempt_at <= now())`,
      );
      if (Number(pending.rows[0]?.count ?? 0) === 0) {
        const waiting = await this.db.query<{ count: string | number }>(
          `select count(*) as count from webhook_deliveries where status in ('pending', 'retrying')`,
        );
        if (Number(waiting.rows[0]?.count ?? 0) === 0) return;
        const retry = await this.retryOptions();
        if (retry.retryBaseMs > 50) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private async recordChange(note: BoardNote, changeKind: string): Promise<void> {
    await this.db.query(
      `insert into board_change_log
         (record_id, change_kind, assigned_to_id, group_id, tags, audience, title, status, trashed, space_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        note.id,
        changeKind.slice(0, 40),
        note.assignedToId,
        note.groupId,
        note.tags.join(","),
        note.audience,
        note.title.slice(0, 200),
        note.status,
        Boolean(note.trashedAt),
        this.spaceId(),
      ],
    );
  }

  async listChanges(input: {
    cursor?: string;
    assignedTo?: string;
    label?: string;
    group?: string;
    limit?: number;
  } = {}): Promise<{ changes: BoardChange[]; next_cursor: string }> {
    const after = decodeCursor(input.cursor);
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    let assignedToId = "";
    if (input.assignedTo?.trim()) {
      const member = await this.findMember(input.assignedTo.trim());
      assignedToId = member?.id ?? input.assignedTo.trim();
    }
    let groupId = "";
    if (input.group?.trim()) {
      const group = await this.findGroup(input.group.trim());
      groupId = group?.id ?? input.group.trim();
    }
    const label = input.label?.trim() ?? "";
    const collected: BoardChange[] = [];
    let scanAfter = after;
    let lastSeq = after;
    while (collected.length < limit) {
      const params: unknown[] = [scanAfter];
      const clauses = ["seq > $1"];
      const space = this.scopedSpace();
      if (space) {
        params.push(space);
        clauses.push(`space_id = $${params.length}`);
      }
      if (assignedToId) {
        params.push(assignedToId);
        clauses.push(`assigned_to_id = $${params.length}`);
      }
      if (groupId) {
        params.push(groupId);
        clauses.push(`group_id = $${params.length}`);
      }
      params.push(Math.max(limit * 3, 50));
      const res = await this.db.query<ChangeRow>(
        `select * from board_change_log where ${clauses.join(" and ")} order by seq asc limit $${params.length}`,
        params,
      );
      if (res.rows.length === 0) break;
      for (const row of res.rows) {
        const change = toChange(row);
        lastSeq = change.seq;
        scanAfter = change.seq;
        if (label) {
          const labels = recordLabels({ tags: change.tags, audience: change.audience });
          if (!labelsIntersect([label], labels) && !change.tags.includes(label) && change.audience !== label) {
            continue;
          }
        }
        collected.push(change);
        if (collected.length >= limit) break;
      }
      if (res.rows.length < Math.max(limit * 3, 50)) break;
    }
    return { changes: collected, next_cursor: encodeCursor(collected.length ? collected[collected.length - 1].seq : lastSeq) };
  }

  async readBoardSettingMap(): Promise<Record<string, string>> {
    const map: Record<string, string> = {};
    try {
      const res = await this.db.query<{ key: string; value: string }>("select key, value from board_settings");
      for (const row of res.rows) map[row.key] = row.value;
    } catch {
      // Settings table may not exist on a partially migrated database.
    }
    return map;
  }

  async writeBoardSetting(key: string, value: string): Promise<void> {
    await this.db.query(
      `insert into board_settings (key, value, updated_at) values ($1, $2, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [key, value],
    );
  }

  async getSettings(): Promise<BoardSettings> {
    if (this.settingsCache) return this.settingsCache;
    const defaults = resolveWebhookRetryOptions(this.webhookRetry);
    const settings: BoardSettings = {
      allowLanHttp: this.allowLanHttpOption ?? envAllowsLanHttp(),
      revokeGrandfatheredLanHttp: this.revokeGrandfatheredLanHttpOption ?? envRevokesGrandfatheredLanHttp(),
      webhookMaxAttempts: defaults.maxAttempts,
      webhookRetryMs: defaults.retryBaseMs,
      webhookMaxAgeMs: defaults.maxAgeMs,
      timezone: process.env.OPEN_MCP_TIMEZONE?.trim() || "",
      timezoneConfirmed: false,
      publicUrl: resolvePublicUrl(this.publicUrlOption),
    };
    try {
      const res = await this.db.query<{ key: string; value: string }>("select key, value from board_settings");
      for (const row of res.rows) {
        if (row.key === "allow_lan_http") settings.allowLanHttp = row.value === "true";
        if (row.key === "revoke_grandfathered_lan_http") settings.revokeGrandfatheredLanHttp = row.value === "true";
        if (row.key === "webhook_max_attempts") settings.webhookMaxAttempts = Number(row.value) || settings.webhookMaxAttempts;
        if (row.key === "webhook_retry_ms") settings.webhookRetryMs = Number(row.value) || settings.webhookRetryMs;
        if (row.key === "webhook_max_age_ms") settings.webhookMaxAgeMs = Number(row.value) || settings.webhookMaxAgeMs;
        if (row.key === "timezone" && row.value.trim()) settings.timezone = row.value.trim();
        if (row.key === "timezone_confirmed") settings.timezoneConfirmed = row.value === "true";
        if (row.key === "public_url" && row.value.trim()) settings.publicUrl = resolvePublicUrl(row.value);
      }
    } catch {
      // Settings table may not exist on a partially migrated database.
    }
    this.settingsCache = settings;
    return settings;
  }

  async updateSettings(patch: Partial<BoardSettings>): Promise<BoardSettings> {
    const current = await this.getSettings();
    const nextTimezone = patch.timezone !== undefined ? patch.timezone.trim() : (current.timezone ?? "");
    if (patch.timezone !== undefined && nextTimezone && !isIanaTimeZone(nextTimezone)) {
      throw new Error("Timezone must be an IANA name.");
    }
    const next: BoardSettings = {
      allowLanHttp: patch.allowLanHttp ?? current.allowLanHttp,
      revokeGrandfatheredLanHttp: patch.revokeGrandfatheredLanHttp ?? current.revokeGrandfatheredLanHttp,
      webhookMaxAttempts: patch.webhookMaxAttempts ?? current.webhookMaxAttempts,
      webhookRetryMs: patch.webhookRetryMs ?? current.webhookRetryMs,
      webhookMaxAgeMs: patch.webhookMaxAgeMs ?? current.webhookMaxAgeMs,
      timezone: nextTimezone,
      timezoneConfirmed: patch.timezoneConfirmed ?? current.timezoneConfirmed ?? false,
      publicUrl: patch.publicUrl ?? current.publicUrl,
    };
    const rows: [string, string][] = [
      ["allow_lan_http", next.allowLanHttp ? "true" : "false"],
      ["revoke_grandfathered_lan_http", next.revokeGrandfatheredLanHttp ? "true" : "false"],
      ["webhook_max_attempts", String(next.webhookMaxAttempts)],
      ["webhook_retry_ms", String(next.webhookRetryMs)],
      ["webhook_max_age_ms", String(next.webhookMaxAgeMs)],
      ["timezone", next.timezone ?? ""],
      ["timezone_confirmed", next.timezoneConfirmed ? "true" : "false"],
      ["public_url", next.publicUrl ?? ""],
    ];
    for (const [key, value] of rows) {
      await this.db.query(
        `insert into board_settings (key, value, updated_at) values ($1, $2, now())
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, value],
      );
    }
    this.settingsCache = next;
    if (next.revokeGrandfatheredLanHttp) await this.deadLetterGrandfatheredLanHttp();
    this.emitChange("board");
    return next;
  }

  async revokeGrandfatheredLanHttp(): Promise<{ settings: BoardSettings; deadLettered: number }> {
    const settings = await this.updateSettings({ revokeGrandfatheredLanHttp: true });
    const deadLettered = await this.deadLetterGrandfatheredLanHttp();
    return { settings, deadLettered };
  }

  private async deadLetterGrandfatheredLanHttp(): Promise<number> {
    const pending = await this.listDeliveries({ limit: 500 });
    let count = 0;
    for (const delivery of pending) {
      if (delivery.status !== "pending" && delivery.status !== "retrying") continue;
      if (!isGrandfatheredLanHttpUrl(delivery.targetUrl, { allowLanHttp: false })) continue;
      await this.recordDeliveryAttempt(
        delivery.id,
        {
          ok: false,
          latencyMs: 0,
          text: "Grandfathered LAN HTTP delivery revoked. Enable LAN HTTP or switch the target to HTTPS/loopback.",
        },
        delivery.attemptCount,
        { status: "dead", deadReason: "grandfathered_lan_http_revoked" },
      );
      count++;
    }
    return count;
  }

  private async recordActivity(input: {
    recordId: string;
    kind: ActivityKind;
    actor: ActorRef | null;
    summary: string;
    body?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.db.query(
      `insert into record_activities
         (id, record_id, kind, actor_id, actor_name, actor_handle, summary, body, metadata_json, space_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        randomUUID(),
        input.recordId,
        input.kind,
        input.actor?.id ?? "",
        (input.actor?.name ?? "").slice(0, 80),
        (input.actor?.handle ?? "").slice(0, 80),
        input.summary.slice(0, 400),
        (input.body ?? "").slice(0, 8000),
        JSON.stringify(input.metadata ?? {}),
        this.spaceId(),
      ],
    );
  }

  private async recordNoteUpdateActivities(input: {
    existing: BoardNote;
    note: BoardNote;
    actor: ActorRef | null;
    patch: NotePatchInput;
    assignedChanged: boolean;
    reopened: boolean;
    statusChanged: boolean;
    priorityChanged: boolean;
    watchChanged: boolean;
    bodyChanged: boolean;
  }): Promise<void> {
    const { existing, note, actor } = input;
    if (input.reopened) {
      await this.recordActivity({
        recordId: note.id,
        kind: "reopened",
        actor,
        summary: `Reopened "${note.title || "Untitled"}"`,
        metadata: { from: existing.status, to: note.status },
      });
    } else if (input.statusChanged) {
      await this.recordActivity({
        recordId: note.id,
        kind: "status_changed",
        actor,
        summary: `Status changed from ${existing.status || "open"} to ${note.status || "open"}`,
        metadata: { from: existing.status, to: note.status },
      });
    }
    if (input.priorityChanged) {
      await this.recordActivity({
        recordId: note.id,
        kind: "priority_changed",
        actor,
        summary: `Priority changed from ${existing.priority} to ${note.priority}`,
        metadata: { from: existing.priority, to: note.priority },
      });
    }
    if (input.assignedChanged) {
      await this.recordActivity({
        recordId: note.id,
        kind: existing.assignedToId ? "reassigned" : "assigned",
        actor,
        summary: existing.assignedToId
          ? `Reassigned from ${existing.assignedTo?.name || "unassigned"} to ${note.assignedTo?.name || "unassigned"}`
          : `Assigned to ${note.assignedTo?.name || "unassigned"}`,
        metadata: { from: existing.assignedToId, to: note.assignedToId },
      });
    }
    if (input.watchChanged) {
      await this.recordActivity({
        recordId: note.id,
        kind: "watcher_changed",
        actor,
        summary: "Watch List updated",
        metadata: { from: existing.watchList, to: note.watchList },
      });
    }
    if (input.patch.comment?.trim()) {
      await this.recordActivity({
        recordId: note.id,
        kind: "comment",
        actor,
        summary: "Comment added",
        body: input.patch.comment.trim(),
      });
    } else if (input.bodyChanged) {
      await this.recordActivity({
        recordId: note.id,
        kind: "work_note",
        actor,
        summary: "Work note updated",
        body: note.body.slice(-2000),
      });
    } else if (
      !input.statusChanged &&
      !input.priorityChanged &&
      !input.assignedChanged &&
      !input.watchChanged &&
      !input.reopened
    ) {
      const changed =
        note.title !== existing.title ||
        note.project !== existing.project ||
        note.audience !== existing.audience ||
        note.kind !== existing.kind ||
        note.callerId !== existing.callerId;
      if (changed) {
        await this.recordActivity({
          recordId: note.id,
          kind: "updated",
          actor,
          summary: `Updated "${note.title || "Untitled"}"`,
        });
      }
    }
  }

  async exportBoard(): Promise<BoardExportPayload> {
    const [notes, members] = await Promise.all([this.listAllNotes(true), this.listMembers()]);
    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      members,
      notes: notes.map((n): ExportedBoardNote => ({
        id: n.id,
        spaceId: n.spaceId,
        spaceSlug: n.spaceSlug,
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
        callerId: n.callerId || undefined,
        assignedToId: n.assignedToId || undefined,
        watchList: n.watchList.length ? n.watchList : undefined,
        groupId: n.groupId || undefined,
        pinned: n.pinned,
        dailyOn: n.dailyOn || undefined,
        trashedAt: n.trashedAt || undefined,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        version: n.version,
      })),
    };
  }

  async importBoard(notesInput: Record<string, unknown>[]): Promise<{
    imported: number;
    updated: number;
    skipped: number;
    conflicts: { id: string; current: BoardNote; incoming: Record<string, unknown> }[];
  }> {
    const result = await this.suppressRecordWebhooks.run(true, () => this.db.withTransaction(() => this.importBoardInTx(notesInput)));
    if (result.imported || result.updated) this.emitChange("board");
    await this.emitSpaceCompletion("import.completed", this.spaceId(), {
      imported: result.imported,
      updated: result.updated,
      skipped: result.skipped,
    });
    return result;
  }

  private async importBoardInTx(notesInput: Record<string, unknown>[]): Promise<{
    imported: number;
    updated: number;
    skipped: number;
    conflicts: { id: string; current: BoardNote; incoming: Record<string, unknown> }[];
  }> {
    try {
      const prepared: Array<{
        raw: Record<string, unknown>;
        id: string;
        title: string;
        body: string;
        projectRaw: string;
        folder: string;
        source: string;
        tags: string[];
        audienceRaw: string;
        groupId: string;
        kind: NoteKind;
        status: string;
        priority: string;
        claimedBy: string;
        callerId: string;
        assignedToId: string;
        watchList: string;
        pinned: boolean;
        dailyOn: string | null;
        trashedAt: string | null;
        createdAt: string;
        updatedAt: string;
        version: number;
      }> = [];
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
        const folder = String(raw.folder ?? "Notes").trim().slice(0, 80) || "Notes";
        const source = String(raw.source ?? "").trim().slice(0, 80);
        const tags = normalizeTags(raw.tags ?? []);
        const audienceRaw = String(raw.for ?? raw.audience ?? "").trim();
        const groupId = String(raw.groupId ?? raw.group_id ?? "");
        const kindRaw = String(raw.kind ?? "note").trim();
        const kind: NoteKind = kindRaw === "handoff" || kindRaw === "task" ? kindRaw : "note";
        const status = normalizeStatus(raw.status);
        const priority = normalizePriority(raw.priority);
        const claimedBy = String(raw.claimedBy ?? raw.claimed_by ?? "").trim().slice(0, 80);
        const callerId = String(raw.callerId ?? raw.caller_id ?? "").trim();
        const assignedToId = String(raw.assignedToId ?? raw.assigned_to_id ?? "").trim();
        const watchList = serializeWatchList(parseWatchList(raw.watchList ?? raw.watch_list ?? []));
        const pinned = Boolean(raw.pinned);
        const dailyOnRaw = String(raw.dailyOn ?? raw.daily_on ?? "").trim();
        const dailyOn = /^\d{4}-\d{2}-\d{2}$/.test(dailyOnRaw) ? dailyOnRaw : null;
        const trashedRaw = String(raw.trashedAt ?? raw.trashed_at ?? "").trim();
        const trashedAt = trashedRaw && !Number.isNaN(Date.parse(trashedRaw)) ? new Date(trashedRaw).toISOString() : null;
        const createdRaw = String(raw.createdAt ?? raw.created_at ?? "").trim();
        const createdAt = createdRaw && !Number.isNaN(Date.parse(createdRaw)) ? new Date(createdRaw).toISOString() : new Date().toISOString();
        const updatedRaw = String(raw.updatedAt ?? raw.updated_at ?? "").trim();
        const updatedAt = updatedRaw && !Number.isNaN(Date.parse(updatedRaw)) ? new Date(updatedRaw).toISOString() : createdAt;
        const incomingVersion = Number(raw.version ?? 1);
        const version =
          Number.isInteger(incomingVersion) && incomingVersion >= 1 && incomingVersion <= MAX_VERSION ? incomingVersion : 1;

        if (callerId && !(await this.getMemberById(callerId))) throw new ImportValidationError("import_member_not_found", "Directory member not found");
        if (assignedToId && !(await this.getMemberById(assignedToId))) throw new ImportValidationError("import_member_not_found", "Directory member not found");
        for (const watcher of parseWatchList(watchList)) {
          if (!(await this.getMemberById(watcher))) throw new ImportValidationError("import_member_not_found", "Directory member not found");
        }
        const foreign = await this.db.query<{ id: string }>(
          "select id from board_notes where id = $1 and space_id <> $2 limit 1",
          [id, this.spaceId()],
        );
        if (foreign.rows[0]) throw new ImportValidationError("import_id_exists", "record id already exists");
        prepared.push({
          raw,
          id,
          title,
          body,
          projectRaw,
          folder,
          source,
          tags,
          audienceRaw,
          groupId,
          kind,
          status,
          priority,
          claimedBy,
          callerId,
          assignedToId,
          watchList,
          pinned,
          dailyOn,
          trashedAt,
          createdAt,
          updatedAt,
          version,
        });
      }

      let imported = 0;
      let updated = 0;
      const conflicts: { id: string; current: BoardNote; incoming: Record<string, unknown> }[] = [];
      for (const row of prepared) {
        const project = row.projectRaw ? await this.resolveProjectName(row.projectRaw) : this.defaultProject;
        const projectRow = await this.findProject(project);
        const group = row.audienceRaw || row.groupId
          ? await this.resolveOptionalGroup(row.audienceRaw, row.groupId)
          : { name: "", id: "" };
        const existing = await this.getNoteById(row.id);
        if (existing) {
          const sameContent =
            existing.title === row.title &&
            existing.body === row.body &&
            existing.project === project &&
            existing.folder === row.folder &&
            existing.source === row.source &&
            existing.tags.join(",") === row.tags.join(",") &&
            existing.kind === row.kind &&
            existing.audience === group.name &&
            existing.status === row.status &&
            existing.priority === row.priority &&
            existing.claimedBy === row.claimedBy &&
            existing.callerId === row.callerId &&
            existing.assignedToId === row.assignedToId &&
            serializeWatchList(existing.watchList) === row.watchList &&
            existing.groupId === group.id &&
            existing.pinned === row.pinned &&
            (existing.dailyOn || "") === (row.dailyOn || "") &&
            (existing.trashedAt || "") === (row.trashedAt || "");
          if (row.version < existing.version || (row.version === existing.version && sameContent)) {
            skipped++;
            continue;
          }
          if (row.version === existing.version && !sameContent) {
            conflicts.push({ id: row.id, current: existing, incoming: row.raw });
            skipped++;
            continue;
          }
          await this.db.query(
            `update board_notes
             set title = $2, body = $3, project = $4, folder = $5, source = $6, tags = $7,
                 kind = $8, audience = $9, status = $10, priority = $11, claimed_by = $12, pinned = $13,
                 daily_on = $14, trashed_at = $15, updated_at = $16, caller_id = $17, assigned_to_id = $18,
                 watch_list = $19, group_id = $20, project_id = $21, version = $22
             where id = $1 and space_id = $23`,
            [row.id, row.title, row.body, project, row.folder, row.source, row.tags.join(","), row.kind, group.name, row.status, row.priority, row.claimedBy, row.pinned, row.dailyOn, row.trashedAt, row.updatedAt, row.callerId || null, row.assignedToId || null, row.watchList, group.id || null, projectRow?.id ?? null, row.version, this.spaceId()],
          );
          await this.syncRecordWatchers(row.id, parseWatchList(row.watchList));
          updated++;
        } else {
          await this.db.query(
            `insert into board_notes
               (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by, pinned, daily_on, trashed_at, created_at, updated_at, caller_id, assigned_to_id, watch_list, group_id, space_id, project_id, version)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
            [row.id, row.title, row.body, project, row.folder, row.source, row.tags.join(","), row.kind, group.name, row.status, row.priority, row.claimedBy, row.pinned, row.dailyOn, row.trashedAt, row.createdAt, row.updatedAt, row.callerId || null, row.assignedToId || null, row.watchList, group.id || null, this.spaceId(), projectRow?.id ?? null, row.version],
          );
          await this.syncRecordWatchers(row.id, parseWatchList(row.watchList));
          imported++;
        }
      }

      return { imported, updated, skipped, conflicts };
    } catch (err) {
      this.importFailure(err);
    }
  }

  private importFailure(err: unknown): never {
    if (err instanceof ImportValidationError) throw err;
    const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
    if (code === "23505") {
      throw new ImportValidationError("import_id_exists", "record id already exists");
    }
    if (code === "23503") {
      throw new ImportValidationError("import_member_not_found", "Directory member not found");
    }
    console.error("[open-mcp] Import failed:", err);
    throw new ImportValidationError("import_failed", "import_failed");
  }

  async listSubtasks(parentId: string): Promise<BoardNote[]> {
    const parent = await this.getNoteById(parentId);
    if (!parent) throw notFoundError(`Note not found: ${parentId}`);
    const res = await this.db.query<NoteRow>(
      "select * from board_notes where parent_id = $1 and trashed_at is null and space_id = $2 order by updated_at desc",
      [parentId, this.spaceId()],
    );
    return this.hydrateMany(res.rows);
  }

  async setParent(id: string, parentId: string | null, actor?: MutationActorInput): Promise<BoardNote> {
    return this.updateNote(id, { parentId, ...actor });
  }

  async listRecordLinks(recordId: string): Promise<{
    record: BoardNote;
    parent: BoardNote | null;
    subtasks: BoardNote[];
    blockedBy: LinkedRecordRef[];
    blocking: LinkedRecordRef[];
    relatedTo: LinkedRecordRef[];
    links: RecordLink[];
  }> {
    const record = await this.getNoteById(recordId);
    if (!record) throw notFoundError(`Note not found: ${recordId}`);
    const parent = record.parentId ? await this.getNoteById(record.parentId) : null;
    const subtasks = await this.listSubtasks(recordId);
    const links = await this.db.query<LinkRow>(
      "select * from record_links where (from_id = $1 or to_id = $1) and space_id = $2 order by created_at asc",
      [recordId, this.spaceId()],
    );
    return {
      record,
      parent,
      subtasks,
      blockedBy: record.blockedBy,
      blocking: record.blocking,
      relatedTo: record.relatedTo,
      links: links.rows.map(toLink),
    };
  }

  async linkRecords(
    fromIdOrName: string,
    toIdOrName: string,
    kind: RecordLinkKind | string,
    actor?: MutationActorInput & { expectedVersion?: number; bumpVersion?: boolean },
  ): Promise<RecordLink & { version: number }> {
    return this.db.withTransaction(async () => {
      const from = await this.resolveRecord(fromIdOrName);
      const to = await this.resolveRecord(toIdOrName);
      const linkKind: RecordLinkKind = kind === "related_to" ? "related_to" : "blocked_by";
      if (from.id === to.id) throw new Error("A record cannot link to itself");
      if (actor?.expectedVersion != null && actor.expectedVersion !== from.version) {
        throw new VersionConflictError(from, from.version);
      }
      if (linkKind === "blocked_by") {
        await this.assertNoBlockedByCycle(from.id, to.id);
      }
      const existing = await this.db.query<LinkRow>(
        "select * from record_links where from_id = $1 and to_id = $2 and kind = $3 and space_id = $4 limit 1",
        [from.id, to.id, linkKind, this.spaceId()],
      );
      if (existing.rows[0]) return { ...toLink(existing.rows[0]), version: from.version };
      if (linkKind === "related_to") {
        const reverse = await this.db.query<LinkRow>(
          "select * from record_links where from_id = $1 and to_id = $2 and kind = $3 and space_id = $4 limit 1",
          [to.id, from.id, linkKind, this.spaceId()],
        );
        if (reverse.rows[0]) return { ...toLink(reverse.rows[0]), version: from.version };
      }
      let version = from.version;
      if (actor?.bumpVersion !== false) {
        version = (await this.bumpNoteVersion(from.id, actor?.expectedVersion)).version;
      }
      const id = randomUUID();
      const res = await this.db.query<LinkRow>(
        `insert into record_links (id, from_id, to_id, kind, space_id)
         values ($1, $2, $3, $4, $5)
         returning *`,
        [id, from.id, to.id, linkKind, this.spaceId()],
      );
      const resolvedActor = actor ? await this.resolveActor(actor) : null;
      await this.recordActivity({
        recordId: from.id,
        kind: "linked",
        actor: resolvedActor,
        summary:
          linkKind === "blocked_by"
            ? `Blocked by "${to.title || "Untitled"}"`
            : `Related to "${to.title || "Untitled"}"`,
        metadata: { to_id: to.id, kind: linkKind },
      });
      if (linkKind === "related_to") {
        await this.recordActivity({
          recordId: to.id,
          kind: "linked",
          actor: resolvedActor,
          summary: `Related to "${from.title || "Untitled"}"`,
          metadata: { to_id: from.id, kind: linkKind },
        });
      }
      await this.bumpNoteVersion(to.id);
      this.emitChange("board", from.id);
      this.emitChange("record_updated", from.id);
      this.emitChange("record_updated", to.id);
      return { ...toLink(res.rows[0]), version };
    });
  }

  async unlinkRecords(
    fromIdOrName: string,
    toIdOrName: string,
    kind: RecordLinkKind | string,
    actor?: MutationActorInput & { expectedVersion?: number; bumpVersion?: boolean },
  ): Promise<{ removed: boolean; version: number }> {
    return this.db.withTransaction(async () => {
      const from = await this.resolveRecord(fromIdOrName);
      const to = await this.resolveRecord(toIdOrName);
      const linkKind: RecordLinkKind = kind === "related_to" ? "related_to" : "blocked_by";
      const existing = await this.db.query<LinkRow>(
        `select * from record_links
         where space_id = $4
           and kind = $3
           and ((from_id = $1 and to_id = $2) or ($3 = 'related_to' and from_id = $2 and to_id = $1))
         limit 1`,
        [from.id, to.id, linkKind, this.spaceId()],
      );
      if (actor?.expectedVersion != null && actor.expectedVersion !== from.version) {
        throw new VersionConflictError(from, from.version);
      }
      if (!existing.rows[0]) {
        return { removed: false, version: from.version };
      }
      let version = from.version;
      if (actor?.bumpVersion !== false) {
        version = (await this.bumpNoteVersion(from.id, actor?.expectedVersion)).version;
      } else if (actor?.expectedVersion != null && actor.expectedVersion !== from.version) {
        throw new VersionConflictError(from, from.version);
      }
      await this.bumpNoteVersion(to.id);
      const res = await this.db.query(
        `delete from record_links
         where space_id = $4
           and kind = $3
           and ((from_id = $1 and to_id = $2) or ($3 = 'related_to' and from_id = $2 and to_id = $1))`,
        [from.id, to.id, linkKind, this.spaceId()],
      );
      const removed = (res.rowCount ?? 0) > 0;
      if (!removed) throw new VersionConflictError((await this.getNoteById(from.id)) ?? from, from.version);
      const resolvedActor = actor ? await this.resolveActor(actor) : null;
      await this.recordActivity({
        recordId: from.id,
        kind: "unlinked",
        actor: resolvedActor,
        summary:
          linkKind === "blocked_by"
            ? `Removed blocker "${to.title || "Untitled"}"`
            : `Removed related record "${to.title || "Untitled"}"`,
        metadata: { to_id: to.id, kind: linkKind },
      });
      this.emitChange("board", from.id);
      this.emitChange("record_updated", from.id);
      this.emitChange("record_updated", to.id);
      return { removed, version };
    });
  }

  private async bumpNoteVersion(id: string, expectedVersion?: number): Promise<BoardNote> {
    const res = await this.db.query<NoteRow>(
      `update board_notes
          set version = version + 1, updated_at = now()
        where id = $1
          and space_id = $3
          and version < 2147483647
          and ($2::int is null or version = $2)
        returning *`,
      [id, expectedVersion ?? null, this.spaceId()],
    );
    if (!res.rows[0]) {
      const current = await this.getNoteById(id);
      if (!current) throw notFoundError(`Note not found: ${id}`);
      throw new VersionConflictError(current, current.version);
    }
    return this.hydrate(res.rows[0]);
  }

  async copyNoteToSpace(id: string, targetSpaceRef: string): Promise<BoardNote> {
    const source = await this.getNoteById(id);
    if (!source) throw notFoundError(`Note not found: ${id}`);
    const target = await resolveSpaceRef(this.db, targetSpaceRef);
    if (!target) throw notFoundError("Space not found");

    return runWithSpace(target.id, async () => {
      const project = await this.resolveProjectName("Inbox");
      const projectRow = await this.findProject(project);
      const copyId = randomUUID();
      const res = await this.db.query<NoteRow>(
        `insert into board_notes
           (id, title, body, project, folder, source, tags, kind, audience, status, priority, claimed_by,
            caller_id, caller_name, caller_handle, caller_kind, assigned_to_id, watch_list, group_id, pinned, daily_on, parent_id, due_at, sla_at, space_id, project_id)
         values ($1, $2, $3, $4, 'Notes', '', '', $5, '', $6, $7, '', null, '', '', '', null, '[]', null, false, null, null, $8, null, $9, $10)
         returning *`,
        [
          copyId,
          source.title,
          source.body,
          project,
          source.kind,
          source.status,
          source.priority,
          source.dueAt || null,
          target.id,
          projectRow?.id ?? null,
        ],
      );
      const note = await this.hydrate(res.rows[0]);
      await this.recordActivity({
        recordId: note.id,
        kind: "created",
        actor: null,
        summary: `Copied ${note.kind} "${note.title || "Untitled"}"`,
        body: note.body.slice(0, 2000),
        metadata: { copied_from: source.id },
      });
      this.emitChange("board", note.id);
      return note;
    });
  }

  async bulkUpdate(
    ids: string[],
    patch: {
      assignedToId?: string;
      status?: string;
      priority?: string;
      addTag?: string;
      archive?: boolean;
      restore?: boolean;
      expectedVersions?: Record<string, number>;
    } & MutationActorInput,
  ): Promise<BoardNote[]> {
    const result = await this.bulkUpdateDetailed(ids, patch);
    return result.updated;
  }

  async bulkUpdateDetailed(
    ids: string[],
    patch: {
      assignedToId?: string;
      status?: string;
      archive?: boolean;
      restore?: boolean;
      priority?: string;
      addTag?: string;
      expectedVersions?: Record<string, number>;
    } & MutationActorInput,
  ): Promise<{ updated: BoardNote[]; results: { id: string; status: "updated" | "conflict"; current?: BoardNote }[] }> {
    const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (unique.length === 0) throw new Error("At least one record id is required");
    for (const id of unique) {
      if (!(await this.getNoteById(id))) throw notFoundError(`Note not found: ${id}`);
    }
    const updated: BoardNote[] = [];
    const results: { id: string; status: "updated" | "conflict"; current?: BoardNote }[] = [];
    await this.db.withTransaction(async () => {
      for (const id of unique) {
        const expectedVersion = patch.expectedVersions?.[id];
        if (patch.expectedVersions && expectedVersion == null) {
          throw new VersionRequiredError();
        }
        try {
          if (patch.archive) {
            const note = await this.trashNote(id, { ...patch, expectedVersion });
            updated.push(note);
            results.push({ id, status: "updated" });
            continue;
          }
          if (patch.restore) {
            const note = await this.restoreNote(id, { ...patch, expectedVersion });
            updated.push(note);
            results.push({ id, status: "updated" });
            continue;
          }
          const current = await this.getNoteById(id);
          const addTag = patch.addTag?.trim();
          const next: NotePatchInput = {
            ...patch,
            expectedVersion,
            ...(patch.priority ? { priority: patch.priority } : {}),
            ...(addTag && current ? { tags: [...new Set([...current.tags, addTag])] } : {}),
          };
          if (patch.status === "claimed" || patch.status === "in_progress") {
            next.status = "claimed";
            if (!next.claimedBy) next.claimedBy = "web-ui";
          }
          const note = await this.updateNote(id, next);
          updated.push(note);
          results.push({ id, status: "updated" });
        } catch (err) {
          if (err instanceof VersionConflictError) {
            results.push({ id, status: "conflict", current: err.current as BoardNote });
            continue;
          }
          throw err;
        }
      }
    });
    return { updated, results };
  }

  async sweepOverdue(now = new Date()): Promise<{ due: number; sla: number; recordIds: string[] }> {
    const notes = await this.listAllNotes(false);
    const recordIds: string[] = [];
    let due = 0;
    let sla = 0;
    for (const note of notes) {
      const dueHit = isOverdue(note, now.getTime()) && !note.dueEscalatedAt;
      const slaHit = isSlaBreached(note, now.getTime()) && !note.slaEscalatedAt;
      if (!dueHit && !slaHit) continue;
      if (dueHit) {
        await this.db.query("update board_notes set due_escalated_at = $2, updated_at = now(), version = version + 1 where id = $1 and space_id = $3 and version < 2147483647", [
          note.id,
          now.toISOString(),
          this.spaceId(),
        ]);
        due += 1;
      }
      if (slaHit) {
        await this.db.query("update board_notes set sla_escalated_at = $2, updated_at = now(), version = version + 1 where id = $1 and space_id = $3 and version < 2147483647", [
          note.id,
          now.toISOString(),
          this.spaceId(),
        ]);
        sla += 1;
      }
      const refreshed = (await this.getNoteById(note.id)) ?? note;
      const reasons = [dueHit ? "due date" : "", slaHit ? "SLA" : ""].filter(Boolean).join(" and ");
      await this.recordActivity({
        recordId: note.id,
        kind: "escalated",
        actor: null,
        summary: `Escalated overdue ${reasons}`,
        metadata: { due: dueHit, sla: slaHit, due_at: note.dueAt, sla_at: note.slaAt },
      });
      this.fireRouting({
        event: "escalated",
        note: refreshed,
        actor: null,
        changes: { due: dueHit, sla: slaHit },
        noticeEvent: "updated",
      });
      recordIds.push(note.id);
      this.emitChange("record_updated", note.id);
    }
    if (recordIds.length) this.emitChange("board");
    return { due, sla, recordIds };
  }

  private async resolveRecord(idOrName: string): Promise<BoardNote> {
    const byId = await this.getNoteById(idOrName);
    if (byId && !byId.trashedAt) return byId;
    const notes = await this.listAllNotes(false);
    const match = notes.find((note) => note.title.toLowerCase() === idOrName.trim().toLowerCase());
    if (!match) throw notFoundError(`Note not found: ${idOrName}`);
    return match;
  }

  private async resolveParentId(recordId: string, parentId: string | null | undefined): Promise<string> {
    const raw = (parentId ?? "").trim();
    if (!raw) return "";
    if (raw === recordId) throw new Error("A record cannot be its own parent");
    const parent = await this.getNoteById(raw);
    if (!parent || parent.trashedAt) throw notFoundError(`Parent record not found: ${raw}`);
    let cursor = parent.parentId;
    const seen = new Set<string>([recordId, parent.id]);
    while (cursor) {
      if (seen.has(cursor) || cursor === recordId) throw new Error("Parent assignment would create a cycle");
      seen.add(cursor);
      const next = await this.getNoteById(cursor);
      cursor = next?.parentId ?? "";
    }
    return parent.id;
  }

  private async assertNoBlockedByCycle(fromId: string, toId: string): Promise<void> {
    const reverse = await this.db.query<LinkRow>(
      "select * from record_links where from_id = $1 and to_id = $2 and kind = 'blocked_by' and space_id = $3 limit 1",
      [toId, fromId, this.spaceId()],
    );
    if (reverse.rows[0]) throw new Error("Direct circular blocked_by cycle is not allowed");
    const stack = [toId];
    const seen = new Set<string>();
    while (stack.length) {
      const current = stack.pop()!;
      if (current === fromId) throw new Error("blocked_by cycle is not allowed");
      if (seen.has(current)) continue;
      seen.add(current);
      const next = await this.db.query<LinkRow>(
        "select to_id from record_links where from_id = $1 and kind = 'blocked_by' and space_id = $2",
        [current, this.spaceId()],
      );
      for (const row of next.rows) stack.push(row.to_id);
    }
  }

  private async replaceLinks(
    recordId: string,
    kind: RecordLinkKind,
    targets: string[],
    actor?: MutationActorInput,
  ): Promise<void> {
    const current = await this.db.query<LinkRow>(
      kind === "related_to"
        ? "select * from record_links where kind = 'related_to' and (from_id = $1 or to_id = $1) and space_id = $2"
        : "select * from record_links where kind = 'blocked_by' and from_id = $1 and space_id = $2",
      [recordId, this.spaceId()],
    );
    const wanted = new Set<string>();
    for (const target of targets) {
      const resolved = await this.resolveRecord(target);
      wanted.add(resolved.id);
    }
    for (const row of current.rows) {
      const other = row.from_id === recordId ? row.to_id : row.from_id;
      if (!wanted.has(other)) await this.unlinkRecords(recordId, other, kind, { ...actor, bumpVersion: false });
    }
    for (const target of wanted) {
      await this.linkRecords(recordId, target, kind, { ...actor, bumpVersion: false });
    }
  }

  private async notifyDependentsOfResolution(blocker: BoardNote, actor: ActorRef | null): Promise<void> {
    const res = await this.db.query<LinkRow>(
      "select * from record_links where to_id = $1 and kind = 'blocked_by' and space_id = $2",
      [blocker.id, this.spaceId()],
    );
    for (const row of res.rows) {
      const dependent = await this.getNoteById(row.from_id);
      if (!dependent || dependent.trashedAt) continue;
      await this.recordActivity({
        recordId: dependent.id,
        kind: "blocker_resolved",
        actor,
        summary: `Blocker "${blocker.title || "Untitled"}" was resolved`,
        metadata: { blocker_id: blocker.id },
      });
      const remaining = dependent.blockedBy.filter((item) => item.id !== blocker.id && item.status !== "done");
      if (remaining.length === 0) {
        await this.recordActivity({
          recordId: dependent.id,
          kind: "unblocked",
          actor,
          summary: `"${dependent.title || "Untitled"}" is unblocked — all blockers are resolved`,
          metadata: { blocker_id: blocker.id },
        });
      }
      this.emitChange("record_updated", dependent.id);
    }
  }

  async listLabels(): Promise<{ id: string; name: string; spaceId: string; version: number }[]> {
    const res = await this.db.query<{ id: string; name: string; space_id: string; version: number }>(
      "select id, name, space_id, version from labels where space_id = $1 order by name asc",
      [currentSpaceId()],
    );
    return res.rows.map((row) => ({
      id: row.id,
      name: row.name,
      spaceId: row.space_id,
      version: Number(row.version ?? 1) || 1,
    }));
  }

  async createLabel(name: string): Promise<{ id: string; name: string; spaceId: string; version: number }> {
    const normalized = name.trim().toLowerCase().slice(0, 48);
    if (!normalized) throw new Error("Label name is required");
    const spaceId = currentSpaceId();
    const id = randomUUID();
    await this.db.query(
      `insert into labels (id, space_id, name, version) values ($1, $2, $3, 1)
       on conflict (space_id, name) do nothing`,
      [id, spaceId, normalized],
    );
    const existing = await this.db.query<{ id: string; name: string; space_id: string; version: number }>(
      "select id, name, space_id, version from labels where space_id = $1 and name = $2 limit 1",
      [spaceId, normalized],
    );
    const row = existing.rows[0];
    if (!row) throw new Error("Failed to create label");
    return { id: row.id, name: row.name, spaceId: row.space_id, version: Number(row.version ?? 1) || 1 };
  }

  async renameLabel(from: string, to: string, expectedVersion?: number): Promise<{ id: string; name: string; version: number }> {
    const current = from.trim().toLowerCase();
    const next = to.trim().toLowerCase();
    if (!current || !next) throw new Error("Label name is required");
    if (expectedVersion == null) throw new VersionRequiredError();
    const spaceId = this.spaceId();
    const existing = await this.db.query<{ id: string; name: string; version: number }>(
      "select id, name, version from labels where space_id = $1 and name = $2 limit 1",
      [spaceId, current],
    );
    if (!existing.rows[0]) throw new ScopeError(NOT_FOUND, 404, -32004);
    if (Number(existing.rows[0].version) !== expectedVersion) {
      throw new VersionConflictError({ id: existing.rows[0].id, name: existing.rows[0].name, version: Number(existing.rows[0].version) }, Number(existing.rows[0].version));
    }
    const res = await this.db.query<{ id: string; version: number }>(
      "update labels set name = $3, version = version + 1, updated_at = now() where space_id = $1 and name = $2 and version = $4 and version < 2147483647 returning id, version",
      [spaceId, current, next, expectedVersion],
    );
    if (!res.rows[0]) {
      const latest = await this.db.query<{ id: string; name: string; version: number }>(
        "select id, name, version from labels where space_id = $1 and id = $2 limit 1",
        [spaceId, existing.rows[0].id],
      );
      if (!latest.rows[0]) throw new ScopeError(NOT_FOUND, 404, -32004);
      throw new VersionConflictError({ id: latest.rows[0].id, name: latest.rows[0].name, version: Number(latest.rows[0].version) }, Number(latest.rows[0].version));
    }
    const notes = await this.listAllNotes(true);
    for (const note of notes) {
      if (!note.tags.includes(current) && note.audience !== current) continue;
      const tags = note.tags.map((tag) => (tag === current ? next : tag));
      await this.updateNote(note.id, { tags, audience: note.audience === current ? next : note.audience });
    }
    const keys = await this.db.query<{ id: string; label_names: string }>(
      "select id, label_names from mcp_keys where space_id = $1",
      [spaceId],
    );
    for (const key of keys.rows) {
      const names = JSON.parse(key.label_names || "[]") as string[];
      if (!names.includes(current)) continue;
      const updated = names.map((name) => (name === current ? next : name));
      await this.db.query("update mcp_keys set label_names = $2 where id = $1", [key.id, JSON.stringify(updated)]);
    }
    return { id: res.rows[0].id, name: next, version: Number(res.rows[0].version) };
  }

  async deleteLabel(name: string, expectedVersion?: number): Promise<void> {
    const current = name.trim().toLowerCase();
    if (expectedVersion == null) throw new VersionRequiredError();
    const spaceId = this.spaceId();
    await this.db.withTransaction(async () => {
      const existing = await this.db.query<{ id: string; name: string; version: number }>(
        "select id, name, version from labels where space_id = $1 and name = $2 limit 1",
        [spaceId, current],
      );
      if (!existing.rows[0]) throw new ScopeError(NOT_FOUND, 404, -32004);
      if (Number(existing.rows[0].version) !== expectedVersion) {
        throw new VersionConflictError({ id: existing.rows[0].id, name: existing.rows[0].name, version: Number(existing.rows[0].version) }, Number(existing.rows[0].version));
      }
      const removed = await this.db.query(
        "delete from labels where space_id = $1 and name = $2 and version = $3",
        [spaceId, current, expectedVersion],
      );
      if ((removed.rowCount ?? 0) === 0) {
        throw new VersionConflictError({ id: existing.rows[0].id, name: current, version: Number(existing.rows[0].version) }, Number(existing.rows[0].version));
      }
      const keys = await this.db.query<{ id: string; label_names: string; restriction_mode: string }>(
        "select id, label_names, restriction_mode from mcp_keys where space_id = $1",
        [spaceId],
      );
      for (const key of keys.rows) {
        const names = JSON.parse(key.label_names || "[]") as string[];
        if (!names.includes(current)) continue;
        const updated = names.filter((item) => item !== current);
        const mode = updated.length === 0 ? "deny_all" : key.restriction_mode;
        await this.db.query(
          "update mcp_keys set label_names = $2, restriction_mode = $3 where id = $1",
          [key.id, JSON.stringify(updated), mode],
        );
      }
      const notes = await this.listAllNotes(true);
      for (const note of notes) {
        if (!note.tags.includes(current) && note.audience !== current) continue;
        await this.updateNote(note.id, {
          tags: note.tags.filter((tag) => tag !== current),
          audience: note.audience === current ? "" : note.audience,
        });
      }
      const disabled = await this.disableHooksLosingLastLabelFilter(spaceId, current);
      this.lastLabelDeleteWarning = disabled.warning;
    });
  }

  async purgeNote(id: string): Promise<void> {
    const existing = await this.getNoteById(id);
    if (!existing) throw new ScopeError(NOT_FOUND, 404, -32004);
    await this.db.query("delete from record_activities where record_id = $1", [id]);
    await this.db.query("delete from record_links where from_id = $1 or to_id = $1", [id]);
    await this.db.query("delete from board_change_log where record_id = $1", [id]);
    await this.db.query("delete from board_notes where id = $1", [id]);
    this.emitChange("board", id);
  }
}
