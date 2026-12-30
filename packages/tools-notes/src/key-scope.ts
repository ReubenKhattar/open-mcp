import {
  keyIsRestricted,
  NOT_FOUND,
  SCOPE_LABEL,
  SCOPE_PROJECT,
  ScopeError,
  type KeyScope,
} from "@open-mcp/core";
import { recordLabels } from "./labels.js";
import type { BoardNote, ProjectRecord } from "./types.js";

export function noteLabels(note: Pick<BoardNote, "tags" | "audience">): string[] {
  return recordLabels({ tags: note.tags, audience: note.audience });
}

export function projectAllowed(scope: KeyScope, project: ProjectRecord | null, projectName: string): boolean {
  if (scope.restrictionMode === "deny_all") return false;
  if (scope.projectIds.length === 0) return true;
  if (project && scope.projectIds.includes(project.id)) return true;
  return scope.projectIds.some((id) => id === projectName);
}

export function labelsAllowed(scope: KeyScope, note: Pick<BoardNote, "tags" | "audience">): boolean {
  if (scope.restrictionMode === "deny_all") return false;
  if (scope.labelNames.length === 0) return true;
  const have = new Set(noteLabels(note));
  return scope.labelNames.some((label) => have.has(label));
}

export function noteVisible(
  note: BoardNote,
  scope: KeyScope | null | undefined,
  projects: ProjectRecord[],
): boolean {
  if (!scope || !keyIsRestricted(scope)) return true;
  if (scope.restrictionMode === "deny_all") return false;
  const project = projects.find(
    (item) => item.name === note.project || item.slug === note.project || item.id === note.project,
  ) ?? null;
  return projectAllowed(scope, project, note.project) && labelsAllowed(scope, note);
}

export function assertNoteVisible(
  note: BoardNote | null,
  scope: KeyScope | null | undefined,
  projects: ProjectRecord[],
): BoardNote {
  if (!note || !noteVisible(note, scope, projects)) {
    throw new ScopeError(NOT_FOUND, 404, -32004);
  }
  return note;
}

export function applyCreateDefaults(
  scope: KeyScope | null | undefined,
  input: { project?: string; tags?: string[] },
  projects: ProjectRecord[],
): { project?: string; tags?: string[] } {
  if (!scope || !keyIsRestricted(scope)) return input;
  if (scope.restrictionMode === "deny_all") {
    throw new ScopeError(scope.projectIds.length === 0 && scope.labelNames.length > 0 ? SCOPE_LABEL : SCOPE_PROJECT);
  }

  let project = input.project;
  if (scope.projectIds.length === 1 && !project?.trim()) {
    const allowed = projects.find((item) => item.id === scope.projectIds[0]);
    project = allowed?.name ?? project;
  } else if (scope.projectIds.length > 1 && !project?.trim()) {
    throw new ScopeError(SCOPE_PROJECT);
  } else if (project?.trim()) {
    const match = projects.find(
      (item) => item.id === project || item.name === project || item.slug === project,
    ) ?? null;
    if (!projectAllowed(scope, match, project)) throw new ScopeError(SCOPE_PROJECT);
  }

  let tags = input.tags;
  if (scope.labelNames.length > 0 && (!tags || tags.length === 0)) {
    tags = [...scope.labelNames];
  } else if (scope.labelNames.length > 0 && tags) {
    const next = { tags, audience: "" };
    if (!labelsAllowed(scope, next)) throw new ScopeError(SCOPE_LABEL);
  }

  return { project, tags };
}

export function visibleNoteIds(
  notes: BoardNote[],
  scope: KeyScope | null | undefined,
  projects: ProjectRecord[],
): Set<string> {
  return new Set(notes.filter((note) => noteVisible(note, scope, projects)).map((note) => note.id));
}

export function redactNoteGraph(note: BoardNote, visibleIds: Set<string>, allNotes: BoardNote[] = []): BoardNote {
  const childCount = allNotes.filter((item) => item.parentId === note.id && visibleIds.has(item.id) && !item.trashedAt).length;
  return {
    ...note,
    parentId: note.parentId && visibleIds.has(note.parentId) ? note.parentId : "",
    relatedTo: note.relatedTo.filter((item) => visibleIds.has(item.id)),
    blockedBy: note.blockedBy.filter((item) => visibleIds.has(item.id)),
    blocking: note.blocking.filter((item) => visibleIds.has(item.id)),
    subtaskCount: allNotes.length ? childCount : note.subtaskCount,
  };
}

export function redactVisibleNotes(
  notes: BoardNote[],
  scope: KeyScope | null | undefined,
  projects: ProjectRecord[],
): BoardNote[] {
  if (!scope || !keyIsRestricted(scope)) return notes;
  const visible = notes.filter((note) => noteVisible(note, scope, projects));
  const visibleIds = new Set(visible.map((note) => note.id));
  return visible.map((note) => redactNoteGraph(note, visibleIds, notes));
}

export function assertMoveAllowed(
  scope: KeyScope | null | undefined,
  next: { project: string; tags: string[]; audience: string },
  projects: ProjectRecord[],
): void {
  if (!scope || !keyIsRestricted(scope)) return;
  const project = projects.find(
    (item) => item.name === next.project || item.slug === next.project || item.id === next.project,
  ) ?? null;
  if (!projectAllowed(scope, project, next.project)) throw new ScopeError(SCOPE_PROJECT);
  if (!labelsAllowed(scope, next)) throw new ScopeError(SCOPE_LABEL);
}

export function scopeFromIdentity(identity: {
  kind: string;
  access?: "read" | "write";
  projectIds?: string[];
  labelNames?: string[];
  restrictionMode?: "open" | "deny_all";
  spaceId?: string;
}): KeyScope | null {
  if (identity.kind === "admin") return null;
  if (!identity.access && !identity.projectIds && !identity.labelNames && !identity.restrictionMode) {
    return {
      access: "write",
      projectIds: [],
      labelNames: [],
      restrictionMode: "open",
      spaceId: identity.spaceId ?? "spc_default",
    };
  }
  return {
    access: identity.access === "read" ? "read" : "write",
    projectIds: identity.projectIds ?? [],
    labelNames: identity.labelNames ?? [],
    restrictionMode: identity.restrictionMode === "deny_all" ? "deny_all" : "open",
    spaceId: identity.spaceId ?? "spc_default",
  };
}
