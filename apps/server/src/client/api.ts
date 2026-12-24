export interface AppConfig {
  serverName: string;
  appName: string;
  publicUrl: string;
  mcpUrl: string;
  driver: "postgres" | "pglite";
  authRequired: boolean;
  authenticated: boolean;
  defaultProject: string;
  toolCount: number;
  modules: { name: string; version: string; description: string; toolCount: number }[];
}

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
  updatedAt: string;
}

export interface BoardPayload {
  notes: BoardNote[];
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}
