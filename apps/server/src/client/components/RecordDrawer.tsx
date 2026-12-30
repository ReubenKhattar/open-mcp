import { useEffect, useRef, useState } from "react";
import { Archive, RotateCcw, Save, Trash2, X } from "lucide-react";
import { ApiError, apiFetch, versionHeaders, type AssignmentGroup, type BoardNote, type DirectoryMember, type NoteKind, type NotePriority, type ProjectRecord, type RecordActivity } from "../api";
import { displayStatus, formatStamp, fromDatetimeLocal, isOverdue, memberName, shortId, toDatetimeLocal, toggleChecklistLine } from "../lib/display";
import { errorMessage } from "../lib/optional-api";
import { MarkdownView } from "../lib/markdown";
import { strings } from "../strings";
import { enqueuePage, useInfiniteScroll } from "../lib/paging";
import { ConflictPanel } from "./desktop/ConflictPanel";
import { MemberSelect, WatchListPicker } from "./MemberSelect";
import { GroupPill, KindPill, MemberPill, PriorityPill, ProjectPill, StatusPill } from "./Pills";

export function RecordDrawer({
  note,
  notes,
  projects,
  groups,
  members,
  actorId,
  onClose,
  onPatch,
  onReload,
  onTrash,
  onRestore,
  onFilter,
  onOpen,
  inline = false,
  onDirtyChange,
}: {
  note: BoardNote;
  notes: BoardNote[];
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  actorId: string;
  onClose: () => void;
  onPatch: (id: string, patch: Record<string, unknown>, version?: number) => Promise<void>;
  onReload: () => Promise<void>;
  onTrash: (note: BoardNote) => Promise<void>;
  onRestore: (note: BoardNote) => Promise<void>;
  onFilter: (patch: Partial<{ project: string; group: string; kind: string; status: string; priority: string; tag: string; callerId: string; assignedToId: string }>) => void;
  onOpen: (id: string) => void;
  inline?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [tagsText, setTagsText] = useState(note.tags.join(", "));
  const [comment, setComment] = useState("");
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [activity, setActivity] = useState<RecordActivity[]>([]);
  const [activityCursor, setActivityCursor] = useState<string | null>(null);
  const [activityPaging, setActivityPaging] = useState(false);
  const activityLoadedCount = useRef(50);
  const activityQueue = useRef(Promise.resolve());
  const activityRecordId = useRef(note.id);
  const activityCursorRef = useRef<string | null>(null);
  activityCursorRef.current = activityCursor;
  const [subtasks, setSubtasks] = useState<BoardNote[]>([]);
  const [linkTarget, setLinkTarget] = useState("");
  const [linkKind, setLinkKind] = useState<"blocked_by" | "related_to">("blocked_by");
  const [conflict, setConflict] = useState<BoardNote | null>(null);
  const conflictRef = useRef<BoardNote | null>(null);
  conflictRef.current = conflict;
  const [confirmPurge, setConfirmPurge] = useState("");
  const editingRef = useRef(false);
  const openRecordId = useRef(note.id);
  const [baseVersion, setBaseVersion] = useState(note.version ?? 1);
  const baseVersionRef = useRef(note.version ?? 1);
  baseVersionRef.current = baseVersion;
  const draftActive = editing || Boolean(comment.trim());

  useEffect(() => {
    editingRef.current = editing;
  }, [editing]);

  useEffect(() => {
    if (openRecordId.current === note.id && editingRef.current) {
      if (note.version !== baseVersion) {
        setConflict(note);
        setError("");
      }
      return;
    }
    openRecordId.current = note.id;
    setTitle(note.title);
    setBody(note.body);
    setTagsText(note.tags.join(", "));
    setEditing(false);
    setConfirmTrash(false);
    setComment("");
    setError("");
    setConflict(null);
    setConfirmPurge("");
    setBaseVersion(note.version);
  }, [note.id, note.version, note.updatedAt, note.title, note.body, note.tags, baseVersion]);

  useEffect(() => {
    if (!draftActive || editing) return;
    if (note.version !== baseVersion) {
      setConflict(note);
      setError("");
    }
  }, [draftActive, editing, note, baseVersion]);

  useEffect(() => {
    let cancelled = false;
    const recordId = note.id;
    const reset = activityRecordId.current !== recordId;
    activityRecordId.current = recordId;
    void enqueuePage(activityQueue, async () => {
      if (cancelled) return;
      if (reset) activityLoadedCount.current = 50;
      try {
        let next: string | null = null;
        let merged: RecordActivity[] = [];
        do {
          const params = new URLSearchParams({ limit: "50" });
          if (next) params.set("cursor", next);
          const data = await apiFetch<{ activity: RecordActivity[]; nextCursor?: string | null }>(`/api/board/${recordId}/activity?${params.toString()}`);
          merged = [...merged, ...data.activity.filter((row) => !merged.some((item) => item.id === row.id))];
          next = data.nextCursor ?? null;
        } while (next && merged.length < activityLoadedCount.current);
        if (cancelled || activityRecordId.current !== recordId) return;
        activityLoadedCount.current = merged.length;
        setActivity(merged);
        activityCursorRef.current = next;
        setActivityCursor(next);
      } catch {
        if (cancelled || activityRecordId.current !== recordId) return;
        setActivity([]);
        setActivityCursor(null);
      }
    });
    void apiFetch<{ notes: BoardNote[] }>(`/api/board/${note.id}/subtasks`)
      .then((data) => {
        if (!cancelled) setSubtasks(data.notes);
      })
      .catch(() => {
        if (!cancelled) setSubtasks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [note.id, note.updatedAt]);

  async function loadMoreActivity() {
    const recordId = note.id;
    await enqueuePage(activityQueue, async () => {
      const cursor = activityCursorRef.current;
      if (!cursor || activityRecordId.current !== recordId) return;
      setActivityPaging(true);
      try {
        const data = await apiFetch<{ activity: RecordActivity[]; nextCursor?: string | null }>(
          `/api/board/${recordId}/activity?limit=50&cursor=${encodeURIComponent(cursor)}`,
        );
        if (activityRecordId.current !== recordId) return;
        setActivity((current) => {
          const merged = [...current, ...data.activity.filter((row) => !current.some((item) => item.id === row.id))];
          activityLoadedCount.current = merged.length;
          return merged;
        });
        activityCursorRef.current = data.nextCursor ?? null;
        setActivityCursor(data.nextCursor ?? null);
      } finally {
        setActivityPaging(false);
      }
    });
  }

  async function patch(fields: Record<string, unknown>): Promise<boolean> {
    try {
      await onPatch(note.id, { ...fields, actor_id: actorId || undefined }, baseVersionRef.current);
      setConflict(null);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const current = (err.body as { current?: BoardNote } | null)?.current;
        if (current) setConflict(current);
        setError("");
        return false;
      }
      setError(err instanceof Error ? err.message : "Save failed");
      return false;
    }
  }

  async function refreshAfterOwnLink(ownVersion: number): Promise<void> {
    setBaseVersion(ownVersion);
    await onReload();
    const data = await apiFetch<{ note: BoardNote }>(`/api/board/${note.id}`, { cache: "no-store" });
    if (data.note.version !== ownVersion) {
      setConflict(data.note);
      setError("");
      return;
    }
    setConflict(null);
  }

  function linkVersion(): number {
    return draftActive ? baseVersion : (note.version ?? 1);
  }

  async function saveEdits() {
    if (conflictRef.current || document.querySelector(".conflict-panel")) return;
    setSaving(true);
    setError("");
    try {
      const latest = await apiFetch<{ note: BoardNote }>(`/api/board/${note.id}`);
      if (conflictRef.current || latest.note.version !== baseVersionRef.current) {
        setConflict(latest.note);
        setError("");
        return;
      }
      const ok = await patch({
        title,
        body,
        tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
      });
      if (ok) setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function toggleCheck(index: number) {
    const next = toggleChecklistLine(note.body, index);
    await patch({ body: next });
  }

  const status = displayStatus(note);
  const dirty = editing && (title !== note.title || body !== note.body || tagsText !== note.tags.join(", ")) || Boolean(comment.trim());

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  return (
    <>
      {!inline && <div className="drawer-backdrop" onClick={onClose} />}
      <aside className={`record-drawer${inline ? " inline" : ""}`} role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true} aria-labelledby="record-title">
        <div className="drawer-head">
          <div>
            <div className="muted">REC {shortId(note.id)}</div>
            {editing ? (
              <>
                <label htmlFor="drawer-title">Title</label>
                <input id="drawer-title" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full mt-6" />
              </>
            ) : (
              <h2 id="record-title">{note.title}</h2>
            )}
            <div className="row mt-8">
              <KindPill kind={note.kind} onClick={() => onFilter({ kind: note.kind })} />
              <StatusPill status={status} onClick={() => onFilter({ status })} />
              <PriorityPill priority={note.priority || "normal"} onClick={() => onFilter({ priority: note.priority || "normal" })} />
              {isOverdue(note) && <span className="pill overdue-pill">Overdue</span>}
              {note.openBlockerCount > 0 && <span className="pill danger">Blocked</span>}
              {note.parentId && <span className="pill">Subtask</span>}
              <ProjectPill name={note.project} onClick={() => onFilter({ project: note.project })} />
              <MemberPill name={memberName(note.caller, note.source)} kind={note.caller?.kind} onClick={() => note.callerId && onFilter({ callerId: note.callerId })} />
              <MemberPill name={memberName(note.assignedTo, note.claimedBy) || "Unassigned"} kind={note.assignedTo?.kind} onClick={() => note.assignedToId && onFilter({ assignedToId: note.assignedToId })} />
              <GroupPill name={note.audience} onClick={() => onFilter({ group: note.audience })} />
            </div>
          </div>
          {!inline && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close record">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="drawer-body">
          {error && <div className="error-banner">{error}</div>}
          {conflict && (
            <ConflictPanel
              current={conflict}
              draftTitle={title}
              draftBody={body}
              onReload={() => {
                setTitle(conflict.title);
                setBody(conflict.body);
                setTagsText(conflict.tags.join(", "));
                setBaseVersion(conflict.version);
                setConflict(null);
                setError("");
                void onReload();
              }}
              onOverwrite={async () => {
                await onPatch(note.id, {
                  title,
                  body,
                  tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
                  actor_id: actorId || undefined,
                }, conflict.version ?? baseVersion);
                setBaseVersion((conflict.version ?? baseVersion) + 1);
                setConflict(null);
                setEditing(false);
              }}
            />
          )}
          <div className="drawer-meta">
            {note.spaceSlug ? (
              <div className="meta-block">
                <label>Space</label>
                <p>{note.spaceSlug}</p>
              </div>
            ) : null}
            <div className="meta-block">
              <label htmlFor="drawer-status">Status</label>
              <select
                id="drawer-status"
                value={status}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === "in_progress") void patch({ status: "in_progress", assignedToId: note.assignedToId || actorId, claimedBy: note.claimedBy || "web-ui" });
                  else if (next === "done") void patch({ status: "done" });
                  else if (next === "blocked") void patch({ status: "blocked" });
                  else void patch({ status: "open" });
                }}
              >
                <option value="open">Open</option>
                <option value="in_progress">In Progress</option>
                <option value="blocked">Blocked</option>
                <option value="done">Done</option>
              </select>
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-priority">Priority</label>
              <select
                id="drawer-priority"
                value={note.priority || "normal"}
                onChange={(e) => void patch({ priority: e.target.value as NotePriority })}
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-kind">Kind</label>
              <select id="drawer-kind" value={note.kind} onChange={(e) => void patch({ kind: e.target.value as NoteKind })}>
                <option value="note">Note</option>
                <option value="task">Task</option>
                <option value="handoff">Handoff</option>
              </select>
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-caller">Caller</label>
              <MemberSelect id="drawer-caller" members={members} value={note.callerId} onChange={(id) => void patch({ callerId: id })} placeholder="No caller" />
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-assigned">Assigned To</label>
              <MemberSelect id="drawer-assigned" members={members} value={note.assignedToId} onChange={(id) => void patch({ assignedToId: id, claimedBy: members.find((m) => m.id === id)?.name ?? "" })} />
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-project">Project</label>
              <input
                id="drawer-project"
                list="drawer-projects"
                defaultValue={note.project}
                key={`${note.id}-project-${note.project}`}
                onBlur={(e) => {
                  if (e.target.value !== note.project) void patch({ project: e.target.value });
                }}
              />
              <datalist id="drawer-projects">
                {projects.map((p) => <option key={p.id} value={p.name} />)}
              </datalist>
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-group">Assignment Group (optional)</label>
              <select
                id="drawer-group"
                value={note.audience}
                onChange={(e) => void patch({ audience: e.target.value })}
              >
                <option value="">No group</option>
                {groups.map((g) => <option key={g.id} value={g.name}>{g.name}</option>)}
              </select>
            </div>
            <div className="meta-block span-all">
              <label id="drawer-watch-label">Watch List</label>
              <div aria-labelledby="drawer-watch-label">
                <WatchListPicker members={members} value={note.watchList} onChange={(ids) => void patch({ watchList: ids })} />
              </div>
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-due">Due Date</label>
              <input
                id="drawer-due"
                type="datetime-local"
                value={toDatetimeLocal(note.dueAt)}
                onChange={(e) => void patch({ dueAt: fromDatetimeLocal(e.target.value) })}
              />
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-sla">SLA</label>
              <input
                id="drawer-sla"
                type="datetime-local"
                value={toDatetimeLocal(note.slaAt)}
                onChange={(e) => void patch({ slaAt: fromDatetimeLocal(e.target.value) })}
              />
            </div>
          </div>

          <div className="dep-panel">
            <strong>Parent / Subtasks / Dependencies</strong>
            <div className="field mt-8">
              <label htmlFor="drawer-parent">Parent</label>
              <select
                id="drawer-parent"
                value={note.parentId}
                onChange={(e) => void patch({ parentId: e.target.value })}
              >
                <option value="">No parent</option>
                {notes.filter((item) => item.id !== note.id && !item.trashedAt).map((item) => (
                  <option key={item.id} value={item.id}>{item.title}</option>
                ))}
              </select>
            </div>
            {note.parentId && (
              <button type="button" className="linkish" onClick={() => onOpen(note.parentId)}>
                Open parent: {notes.find((item) => item.id === note.parentId)?.title || note.parentId}
              </button>
            )}
            <div className="dep-list">
              <div className="muted">Subtasks</div>
              {subtasks.length === 0 ? <div className="muted">No subtasks.</div> : subtasks.map((item) => (
                <div key={item.id} className="dep-row">
                  <button type="button" className="linkish" onClick={() => onOpen(item.id)}>{item.title}</button>
                  <span className="muted">{item.status || "open"}</span>
                </div>
              ))}
            </div>
            <div className="dep-list">
              <div className="muted">Blocked by</div>
              {(note.blockedBy ?? []).length === 0 ? <div className="muted">No blockers.</div> : note.blockedBy.map((item) => (
                <div key={item.id} className="dep-row">
                  <button type="button" className="linkish" onClick={() => onOpen(item.id)}>{item.title}</button>
                  <button
                    type="button"
                    className="secondary sm"
                    onClick={() => void apiFetch<{ version: number }>(`/api/board/${note.id}/unlink`, { method: "POST", headers: versionHeaders(linkVersion()), body: JSON.stringify({ toId: item.id, kind: "blocked_by", actor_id: actorId || undefined }) }).then((result) => refreshAfterOwnLink(result.version)).catch((err) => setError(err instanceof Error ? err.message : "Failed to unlink"))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <div className="dep-list">
              <div className="muted">Related</div>
              {(note.relatedTo ?? []).length === 0 ? <div className="muted">No related records.</div> : note.relatedTo.map((item) => (
                <div key={item.id} className="dep-row">
                  <button type="button" className="linkish" onClick={() => onOpen(item.id)}>{item.title}</button>
                  <button
                    type="button"
                    className="secondary sm"
                    onClick={() => void apiFetch<{ version: number }>(`/api/board/${note.id}/unlink`, { method: "POST", headers: versionHeaders(linkVersion()), body: JSON.stringify({ toId: item.id, kind: "related_to", actor_id: actorId || undefined }) }).then((result) => refreshAfterOwnLink(result.version)).catch((err) => setError(err instanceof Error ? err.message : "Failed to unlink"))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <div className="row">
              <select value={linkKind} onChange={(e) => setLinkKind(e.target.value as "blocked_by" | "related_to")} aria-label="Link kind">
                <option value="blocked_by">Blocked by</option>
                <option value="related_to">Related to</option>
              </select>
              <select value={linkTarget} onChange={(e) => setLinkTarget(e.target.value)} aria-label="Link target record">
                <option value="">Select record…</option>
                {notes.filter((item) => item.id !== note.id && !item.trashedAt).map((item) => (
                  <option key={item.id} value={item.id}>{item.title}</option>
                ))}
              </select>
              <button
                type="button"
                className="secondary sm"
                disabled={!linkTarget}
                onClick={() => {
                  void apiFetch<{ version: number }>(`/api/board/${note.id}/links`, {
                    method: "POST",
                    headers: versionHeaders(linkVersion()),
                    body: JSON.stringify({ toId: linkTarget, kind: linkKind, actor_id: actorId || undefined }),
                  }).then((result) => {
                    setLinkTarget("");
                    return refreshAfterOwnLink(result.version);
                  }).catch((err) => {
                    if (err instanceof ApiError && err.status === 409) {
                      const current = (err.body as { current?: BoardNote } | null)?.current;
                      if (current) setConflict(current);
                      setError("");
                      return;
                    }
                    setError(errorMessage(err, "Failed to link"));
                  });
                }}
              >
                Add link
              </button>
            </div>
          </div>

          <div className="row space-between mb-8">
            <strong>Description</strong>
            {!editing ? (
              <button type="button" className="secondary sm" onClick={() => { editingRef.current = true; setBaseVersion(note.version); setEditing(true); }}>Edit</button>
            ) : (
              <div className="row">
                {!inline && (
                  <button id="record-save" type="button" className="sm record-save" onClick={() => void saveEdits()} disabled={saving || Boolean(conflict)}>
                    <Save size={13} /> Save
                  </button>
                )}
                <button type="button" className="secondary sm" onClick={() => { setEditing(false); setTitle(note.title); setBody(note.body); }}>
                  Cancel
                </button>
              </div>
            )}
          </div>

          {editing ? (
            <>
              <label htmlFor="drawer-body">Description</label>
              <textarea id="drawer-body" value={body} onChange={(e) => setBody(e.target.value)} />
              <div className="field mt-10">
                <label htmlFor="drawer-tags">Tags</label>
                <input id="drawer-tags" value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
              </div>
            </>
          ) : (
            <MarkdownView body={note.body} onToggleCheck={(index) => void toggleCheck(index)} />
          )}

          {!editing && note.tags.length > 0 && (
            <div className="row mt-12">
              {note.tags.map((tag) => (
                <button key={tag} type="button" className="pill" onClick={() => onFilter({ tag })}>
                  #{tag}
                </button>
              ))}
            </div>
          )}

          <div className="activity-panel">
            <div className="row space-between mb-8">
              <strong>Activity Timeline</strong>
              <span className="muted">{activity.length} event{activity.length === 1 ? "" : "s"}</span>
            </div>
            <ol className="activity-timeline">
              {activity.length === 0 ? (
                <li className="muted">No activity recorded yet.</li>
              ) : activity.map((item) => (
                <li key={item.id} className={`activity-item kind-${item.kind}`}>
                  <div className="activity-dot" />
                  <div>
                    <div className="row gap-6">
                      <span className="pill accent">{item.actorName || item.actorHandle || "System"}</span>
                      <span className="pill">{item.kind.replaceAll("_", " ")}</span>
                      <span className="muted">{formatStamp(item.createdAt)}</span>
                    </div>
                    <div className="mt-4">{item.summary}</div>
                    {item.body && <div className="activity-body">{item.body}</div>}
                  </div>
                </li>
              ))}
            </ol>
            {activityCursor && (
              <ActivityPager
                busy={activityPaging}
                onLoadMore={() => { void loadMoreActivity(); }}
              />
            )}
          </div>

          <div className="field mt-16">
            <label htmlFor="drawer-comment">Work note / comment</label>
            <textarea id="drawer-comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a work note. Caller and Watch List are notified unless you are the actor." />
            <button
              type="button"
              className="secondary sm"
              disabled={!comment.trim()}
              onClick={() => {
                void patch({ comment }).then((ok) => {
                  if (ok) setComment("");
                });
              }}
            >
              Add comment
            </button>
          </div>

          <div className="card mt-16 mb-0">
            <h3>Record metadata</h3>
            <div className="muted">ID: {note.id}</div>
            <div className="muted">Source: {note.source || "—"}</div>
            <div className="muted">Folder: {note.folder || "—"}</div>
            <div className="muted">Created: {formatStamp(note.createdAt)}</div>
            <div className="muted">Updated: {formatStamp(note.updatedAt)}</div>
            <div className="muted">Due: {note.dueAt ? formatStamp(note.dueAt) : "—"}</div>
            <div className="muted">SLA: {note.slaAt ? formatStamp(note.slaAt) : "—"}</div>
            {note.trashedAt && <div className="muted">Trashed: {formatStamp(note.trashedAt)}</div>}
          </div>
        </div>

        <div className="drawer-actions">
          {note.kind !== "note" && status !== "in_progress" && status !== "done" && (
            <button type="button" className="secondary" onClick={() => void patch({ status: "in_progress", assignedToId: note.assignedToId || actorId })}>
              Claim
            </button>
          )}
          {status !== "done" && (
            <button type="button" onClick={() => void patch({ status: "done" })}>Complete</button>
          )}
          {status !== "blocked" && status !== "done" && (
            <button type="button" className="secondary" onClick={() => void patch({ status: "blocked" })}>Block</button>
          )}
          {(status === "done" || status === "in_progress" || status === "blocked") && (
            <button type="button" className="secondary" onClick={() => void patch({ status: "reopen" })}>
              <RotateCcw size={14} /> Reopen
            </button>
          )}
          {note.assignedToId && (
            <button type="button" className="secondary" onClick={() => void patch({ assignedToId: "", claimedBy: "" })}>
              Unassign
            </button>
          )}
          {inline && (
            <button id="record-save" type="button" className="sm record-save" onClick={() => void saveEdits()} disabled={saving || Boolean(conflict)}>
              <Save size={13} /> {saving ? strings.working : strings.save}
            </button>
          )}
          {note.trashedAt ? (
            <>
              <button type="button" className="secondary" onClick={() => void onRestore(note)}>
                <Archive size={14} /> Restore
              </button>
              <label className="field">
                <label htmlFor="drawer-purge">Type the record title to delete permanently</label>
                <input id="drawer-purge" value={confirmPurge} onChange={(e) => setConfirmPurge(e.target.value)} />
              </label>
              <button
                type="button"
                className="danger"
                disabled={confirmPurge !== note.title}
                onClick={() => {
                  void apiFetch(`/api/board/${note.id}`, { method: "DELETE", headers: versionHeaders(note.version ?? 1) }).then(onClose);
                }}
              >
                {strings.deletePermanently}
              </button>
            </>
          ) : confirmTrash ? (
            <>
              <button type="button" className="danger" onClick={() => void onTrash(note).catch(() => undefined)}>Confirm archive</button>
              <button type="button" className="secondary" onClick={() => setConfirmTrash(false)}>Cancel</button>
            </>
          ) : (
            <button type="button" className="danger" onClick={() => setConfirmTrash(true)}>
              <Trash2 size={14} /> Archive
            </button>
          )}
        </div>
      </aside>
    </>
  );
}

function ActivityPager({
  busy,
  onLoadMore,
}: {
  busy: boolean;
  onLoadMore: () => void;
}) {
  const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 820px)").matches;
  const sentinel = useInfiniteScroll(phone, onLoadMore, busy);
  if (phone) return <div ref={sentinel} className="infinite-sentinel" data-testid="comments-sentinel" />;
  return (
    <div className="load-more-row">
      <button type="button" className="secondary sm" disabled={busy} onClick={onLoadMore}>{strings.loadMore}</button>
    </div>
  );
}
