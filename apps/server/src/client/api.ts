export interface AppConfig {
  serverName: string;
  appName: string;
  publicUrl: string;
  mcpUrl: string;
  driver: "postgres" | "pglite";
  authRequired: boolean;
  authenticated: boolean;
  adminLocked?: boolean;
  insecureOpenAdmin?: boolean;
  hasUiPassword?: boolean;
  passwordConfigured?: boolean;
  openAdminDisabled?: boolean;
  localRequest?: boolean;
  setupCodeRequired?: boolean;
  canSetPassword?: boolean;
  hostAllowlistPending?: boolean;
  hostAllowlistWarning?: string;
  defaultProject: string;
  toolCount: number;
  modules: { name: string; version: string; description: string; toolCount: number }[];
}

export type NoteKind = "note" | "handoff" | "task";
export type NoteStatus = "" | "open" | "claimed" | "done" | "blocked";
export type NotePriority = "low" | "normal" | "high" | "critical";
export type MemberKind = "user" | "bot";

export const ROUTING_EVENTS = [
  "created",
  "assigned",
  "reassigned",
  "reopened",
  "resolved",
  "closed",
  "blocked",
  "status_changed",
  "work_note",
  "comment",
  "escalated",
] as const;

export type RoutingEvent = (typeof ROUTING_EVENTS)[number];

export interface MemberSummary {
  id: string;
  name: string;
  handle: string;
  kind: MemberKind;
  role: string;
}

export interface DirectoryMember extends MemberSummary {
  webhookUrl: string;
  hasWebhookSecret: boolean;
  hasWebhookSigningSecret: boolean;
  webhookLabels: string[];
  webhookEvents: RoutingEvent[];
  lanHttpGrandfathered: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemberDeletePreview {
  member: DirectoryMember;
  boundKeys: number;
  pendingDeliveries: number;
  assignedRecords: number;
  callerRecords: number;
  watchListRecords: number;
  groups: number;
  webhookConfigured: boolean;
  hasWebhookSecret: boolean;
  hasWebhookSigningSecret: boolean;
  webhookLabels: string[];
}

export interface BoardNote {
  id: string;
  title: string;
  body: string;
  project: string;
  folder: string;
  source: string;
  tags: string[];
  kind: NoteKind;
  audience: string;
  status: NoteStatus;
  priority: NotePriority;
  claimedBy: string;
  callerId: string;
  assignedToId: string;
  watchList: string[];
  groupId: string;
  caller: MemberSummary | null;
  assignedTo: MemberSummary | null;
  watchers: MemberSummary[];
  pinned: boolean;
  dailyOn: string;
  trashedAt: string;
  createdAt: string;
  updatedAt: string;
  parentId: string;
  dueAt: string;
  slaAt: string;
  dueEscalatedAt: string;
  slaEscalatedAt: string;
  version: number;
  blockedBy: LinkedRecordRef[];
  blocking: LinkedRecordRef[];
  relatedTo: LinkedRecordRef[];
  subtaskCount: number;
  openBlockerCount: number;
}

export interface LinkedRecordRef {
  id: string;
  title: string;
  status: NoteStatus;
  kind: NoteKind;
}

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  archivedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AssignmentGroup {
  id: string;
  name: string;
  slug: string;
  description: string;
  webhookUrl: string;
  hasWebhookBearer: boolean;
  hasWebhookSigningSecret: boolean;
  webhookLabels: string[];
  lanHttpGrandfathered: boolean;
  members: MemberSummary[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyRecord {
  id: string;
  label: string;
  note: string;
  tokenPrefix: string;
  status: "active" | "revoked";
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  memberId: string | null;
  spaceId?: string;
  access?: "read" | "write";
  projectIds?: string[];
  labelNames?: string[];
  restrictionMode?: "open" | "deny_all";
}

export interface RecordActivity {
  id: string;
  recordId: string;
  kind: string;
  actorId: string;
  actorName: string;
  actorHandle: string;
  summary: string;
  body: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
  eventId: string;
  targetType: "member" | "group" | "global";
  targetId: string;
  targetName: string;
  targetUrl: string;
  event: string;
  recordId: string;
  httpStatus: number | null;
  latencyMs: number;
  ok: boolean;
  status: "pending" | "retrying" | "delivered" | "dead";
  errorMessage: string;
  deadReason: string;
  attemptCount: number;
  payloadJson: string;
  route: string;
  nextAttemptAt: string;
  lanHttpGrandfathered: boolean;
  createdAt: string;
  lastAttemptAt: string;
}

export interface BoardSettings {
  allowLanHttp: boolean;
  revokeGrandfatheredLanHttp: boolean;
  webhookMaxAttempts: number;
  webhookRetryMs: number;
  webhookMaxAgeMs: number;
}

export interface KeyAuditEvent {
  id: string;
  keyId: string;
  keyLabel: string;
  at: string;
  kind: string;
  tool: string;
  ok: boolean | null;
  error: string;
  target: string;
  actor: string;
}

export interface NoteHookRecord {
  id: string;
  environment: "preview" | "production" | "all";
  name: string;
  url: string;
  hasBearer: boolean;
  hasSigningSecret: boolean;
  webhookLabels: string[];
  lanHttpGrandfathered: boolean;
  version: number;
  updatedAt: string;
}

export interface BoardPayload {
  notes: BoardNote[];
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
}

export interface WebhookPingResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  text: string;
}

export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export function versionHeaders(version: number | undefined): Record<string, string> {
  return version ? { "If-Match": `"${version}"` } : {};
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/api/auth/") && path !== "/api/config") {
      unauthorizedHandler?.();
    }
    const message =
      res.status === 409 && data.code !== "restore_conflict"
        ? "This record changed while you were editing."
        : (typeof data.message === "string" && data.message) || (data.error as string) || (data.text as string) || `Request failed (${res.status})`;
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

export function deriveHandle(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export const ACTING_AS_KEY = "open-mcp-acting-as";
