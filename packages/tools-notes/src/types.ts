export type NoteKind = "note" | "handoff" | "task";
export type NoteStatus = "" | "open" | "claimed" | "done";
export type NotePriority = "low" | "normal" | "high" | "critical";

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
  pinned: boolean;
  dailyOn: string;
  trashedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  archivedAt: string | null;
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
  createdAt: string;
  updatedAt: string;
}

export interface NoteHookRecord {
  id: string;
  environment: "preview" | "production" | "all";
  name: string;
  url: string;
  hasBearer: boolean;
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

export interface ExportedBoardNote {
  id: string;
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
  pinned?: boolean;
  dailyOn?: string;
  trashedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BoardExportPayload {
  version: number;
  exportedAt: string;
  notes: ExportedBoardNote[];
}
