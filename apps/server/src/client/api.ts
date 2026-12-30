import { DEFAULT_SPACE_ID, SPACE_HEADER, readStoredSpaceId } from "./lib/space";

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
  spaceId: string;
  spaceSlug: string;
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
  dueOn?: string;
  dueDateOnly?: boolean;
  slaOn?: string;
  slaDateOnly?: boolean;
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
  fingerprint?: string;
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
  publicUrl?: string;
  timezone?: string;
  timezoneConfirmed?: boolean;
  auditRetentionDays?: number;
  deliveryRetentionDays?: number;
  backupInterval?: string;
  backupRetention?: number;
  backupMirrorDir?: string;
  grandfatheredTargetCount?: number;
  trustProxy?: boolean;
  insecureOpenAdmin?: boolean;
  rateLimit?: { loginFailures?: number; globalFailures?: number };
  tokens?: { adminTokenSet?: boolean; mcpTokenSet?: boolean; mcpTokenSpace?: string };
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
  nextCursor?: string | null;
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

let currentSpaceId = typeof localStorage === "undefined" ? DEFAULT_SPACE_ID : readStoredSpaceId();
let onUnauthorized: (() => void) | null = null;

export function setApiSpaceId(id: string): void {
  currentSpaceId = id || DEFAULT_SPACE_ID;
}

export function getApiSpaceId(): string {
  return currentSpaceId;
}

export function versionHeaders(version: number | undefined): Record<string, string> {
  return version ? { "If-Match": `"${version}"` } : {};
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfter: string | null;
  body: unknown;
  constructor(message: string, status: number, code = "", retryAfter: string | null = null, body: unknown = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.body = body;
  }
}

const BOARD_WIDE_PREFIXES = [
  "/api/spaces",
  "/api/backups",
  "/api/auth/password",
  "/api/settings",
  "/api/config",
  "/api/sessions",
  "/api/first-run",
  "/api/allowed-hosts",
  "/api/public-url",
  "/api/webhooks/revoke-grandfathered-lan-http",
  "/api/connect/test",
  "/api/audit",
  "/api/health",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/setup-code",
];

function isBoardWide(path: string): boolean {
  const clean = path.split("?")[0] ?? path;
  return BOARD_WIDE_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type") && init?.body && !(init.body instanceof FormData) && !(init.body instanceof Blob)) {
    headers.set("Content-Type", "application/json");
  }
  if (!isBoardWide(path) && !headers.has(SPACE_HEADER)) headers.set(SPACE_HEADER, currentSpaceId);
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/api/auth/") && path !== "/api/config") {
      onUnauthorized?.();
    }
    const payload = data as { error?: string; text?: string; code?: string };
    const message =
      res.status === 409 && data.code !== "restore_conflict"
        ? "This record changed while you were editing."
        : payload.code || payload.error || payload.text || `Request failed (${res.status})`;
    throw new ApiError(
      message,
      res.status,
      payload.code ?? "",
      res.headers.get("Retry-After"),
      data,
    );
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
