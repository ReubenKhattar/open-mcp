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

export const ASSIGNEE_ROUTING_EVENTS: RoutingEvent[] = [
  "created",
  "assigned",
  "reassigned",
  "reopened",
  "escalated",
];

export const WATCH_ROUTING_EVENTS: RoutingEvent[] = [
  "resolved",
  "closed",
  "blocked",
  "status_changed",
  "work_note",
  "comment",
  "escalated",
];

export interface DirectoryMember {
  id: string;
  name: string;
  handle: string;
  kind: MemberKind;
  role: string;
  webhookUrl: string;
  hasWebhookSecret: boolean;
  hasWebhookSigningSecret: boolean;
  webhookEnabled: boolean;
  webhookLabels: string[];
  webhookEvents: RoutingEvent[];
  lanHttpGrandfathered: boolean;
  spaceId: string;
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

export interface MemberDeleteResult {
  member: DirectoryMember;
  revokeKeys: boolean;
  preview: MemberDeletePreview;
}

export interface MemberSummary {
  id: string;
  name: string;
  handle: string;
  kind: MemberKind;
  role: string;
}

export interface ActorRef {
  id: string;
  handle: string;
  name: string;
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
  dueEscalatedAt: string;
  slaEscalatedAt: string;
  version: number;
  blockedBy: LinkedRecordRef[];
  blocking: LinkedRecordRef[];
  relatedTo: LinkedRecordRef[];
  subtaskCount: number;
  openBlockerCount: number;
}

export type RecordLinkKind = "blocked_by" | "related_to";

export interface RecordLink {
  id: string;
  fromId: string;
  toId: string;
  kind: RecordLinkKind;
  createdAt: string;
}

export interface LinkedRecordRef {
  id: string;
  title: string;
  status: NoteStatus;
  kind: NoteKind;
}

export const CHANGE_TOPICS = [
  "board",
  "directory",
  "groups",
  "projects",
  "deliveries",
  "keys",
  "record_updated",
] as const;

export type ChangeTopic = (typeof CHANGE_TOPICS)[number];

export interface ChangeEvent {
  type: ChangeTopic;
  recordId?: string;
  spaceId: string;
  spaceSlug: string;
  at: string;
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
  webhookEnabled: boolean;
  webhookLabels: string[];
  lanHttpGrandfathered: boolean;
  spaceId: string;
  members: MemberSummary[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const ACTIVITY_KINDS = [
  "created",
  "status_changed",
  "priority_changed",
  "assigned",
  "reassigned",
  "watcher_changed",
  "comment",
  "work_note",
  "updated",
  "reopened",
  "archived",
  "restored",
  "linked",
  "unlinked",
  "parent_changed",
  "due_changed",
  "blocker_resolved",
  "unblocked",
  "escalated",
] as const;

export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export interface RecordActivity {
  id: string;
  recordId: string;
  kind: ActivityKind;
  actorId: string;
  actorName: string;
  actorHandle: string;
  summary: string;
  body: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export type WebhookTargetType = "member" | "group" | "global";
export type WebhookDeliveryStatus = "pending" | "retrying" | "held" | "delivered" | "dead";

export interface WebhookDelivery {
  id: string;
  eventId: string;
  targetType: WebhookTargetType;
  targetId: string;
  targetName: string;
  targetUrl: string;
  event: string;
  recordId: string;
  httpStatus: number | null;
  latencyMs: number;
  ok: boolean;
  status: WebhookDeliveryStatus;
  errorMessage: string;
  deadReason: string;
  attemptCount: number;
  payloadJson: string;
  route: string;
  nextAttemptAt: string;
  lanHttpGrandfathered: boolean;
  spaceId: string;
  createdAt: string;
  lastAttemptAt: string;
}

export interface BoardChange {
  seq: number;
  recordId: string;
  changeKind: string;
  assignedToId: string;
  groupId: string;
  tags: string[];
  audience: string;
  title: string;
  status: string;
  trashed: boolean;
  changedAt: string;
}

export interface BoardSettings {
  allowLanHttp: boolean;
  revokeGrandfatheredLanHttp: boolean;
  webhookMaxAttempts: number;
  webhookRetryMs: number;
  webhookMaxAgeMs: number;
  timezone?: string;
  timezoneConfirmed?: boolean;
  publicUrl: string;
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
  enabled: boolean;
  spaceId: string;
  version: number;
  updatedAt: string;
}

export interface NoteNotice {
  id: string;
  event: "created" | "updated" | "done";
  title: string;
  status: string;
  for: string;
  project: string;
}

export interface MemberWebhookPayload {
  event: RoutingEvent | "test";
  timestamp: string;
  actor: ActorRef | null;
  recipient: ActorRef;
  record: Record<string, unknown> | null;
  comment?: string;
  changes?: Record<string, unknown>;
  test?: boolean;
  source?: string;
  delivery_id?: string;
  event_id?: string;
}

export interface ExportedBoardNote {
  id: string;
  spaceId: string;
  spaceSlug: string;
  title: string;
  body: string;
  project: string;
  folder: string;
  source: string;
  tags: string[];
  kind: string;
  for: string;
  status: string;
  priority?: string;
  claimedBy: string;
  callerId?: string;
  assignedToId?: string;
  watchList?: string[];
  groupId?: string;
  pinned?: boolean;
  dailyOn?: string;
  trashedAt?: string;
  createdAt: string;
  updatedAt: string;
  version?: number;
  parentId?: string;
  dueAt?: string;
  slaAt?: string;
}

export interface BoardExportPayload {
  version: number;
  exportedAt: string;
  notes: ExportedBoardNote[];
  members?: DirectoryMember[];
}

export interface MutationActorInput {
  actorId?: string;
  actor?: string;
  actorHandle?: string;
}
