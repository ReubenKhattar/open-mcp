import { useEffect, useState } from "react";
import { Archive, RotateCcw, Save, Trash2, X } from "lucide-react";
import { apiFetch, type AssignmentGroup, type BoardNote, type DirectoryMember, type NoteKind, type NotePriority, type ProjectRecord, type RecordActivity } from "../api";
import { displayStatus, formatStamp, memberName, shortId, toggleChecklistLine } from "../lib/display";
import { MarkdownView } from "../lib/markdown";
import { MemberSelect, WatchListPicker } from "./MemberSelect";
import { GroupPill, KindPill, MemberPill, PriorityPill, ProjectPill, StatusPill } from "./Pills";

export function RecordDrawer({
  note,
  projects,
  groups,
  members,
  actorId,
  onClose,
  onPatch,
  onTrash,
  onRestore,
  onFilter,
}: {
  note: BoardNote;
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  actorId: string;
  onClose: () => void;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onTrash: (note: BoardNote) => Promise<void>;
  onRestore: (note: BoardNote) => Promise<void>;
  onFilter: (patch: Partial<{ project: string; group: string; kind: string; status: string; priority: string; tag: string; callerId: string; assignedToId: string }>) => void;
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

  useEffect(() => {
    setTitle(note.title);
    setBody(note.body);
    setTagsText(note.tags.join(", "));
    setEditing(false);
    setConfirmTrash(false);
    setComment("");
    setError("");
  }, [note.id, note.updatedAt, note.title, note.body, note.tags]);

  useEffect(() => {
    let cancelled = false;
    void apiFetch<{ activity: RecordActivity[] }>(`/api/board/${note.id}/activity`)
      .then((data) => {
        if (!cancelled) setActivity(data.activity);
      })
      .catch(() => {
        if (!cancelled) setActivity([]);
      });
    return () => {
      cancelled = true;
    };
  }, [note.id, note.updatedAt]);

  async function patch(fields: Record<string, unknown>) {
    await onPatch(note.id, { ...fields, actor_id: actorId || undefined });
  }

  async function saveEdits() {
    setSaving(true);
    setError("");
    try {
      await patch({
        title,
        body,
        tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
      });
      setEditing(false);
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

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="record-drawer" role="dialog" aria-labelledby="record-title">
        <div className="drawer-head">
          <div>
            <div className="muted">REC {shortId(note.id)}</div>
            {editing ? (
              <input value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: "100%", marginTop: 6 }} />
            ) : (
              <h2 id="record-title">{note.title}</h2>
            )}
            <div className="row" style={{ marginTop: 8 }}>
              <KindPill kind={note.kind} onClick={() => onFilter({ kind: note.kind })} />
              <StatusPill status={status} onClick={() => onFilter({ status })} />
              <PriorityPill priority={note.priority || "normal"} onClick={() => onFilter({ priority: note.priority || "normal" })} />
              <ProjectPill name={note.project} onClick={() => onFilter({ project: note.project })} />
              <MemberPill name={memberName(note.caller, note.source)} kind={note.caller?.kind} onClick={() => note.callerId && onFilter({ callerId: note.callerId })} />
              <MemberPill name={memberName(note.assignedTo, note.claimedBy) || "Unassigned"} kind={note.assignedTo?.kind} onClick={() => note.assignedToId && onFilter({ assignedToId: note.assignedToId })} />
              <GroupPill name={note.audience} onClick={() => onFilter({ group: note.audience })} />
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close record">
            <X size={16} />
          </button>
        </div>

        <div className="drawer-body">
          {error && <div className="error-banner">{error}</div>}
          <div className="drawer-meta">
            <div className="meta-block">
              <label>Status</label>
              <select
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
              <label>Priority</label>
              <select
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
              <label>Kind</label>
              <select value={note.kind} onChange={(e) => void patch({ kind: e.target.value as NoteKind })}>
                <option value="note">Note</option>
                <option value="task">Task</option>
                <option value="handoff">Handoff</option>
              </select>
            </div>
            <div className="meta-block">
              <label>Caller</label>
              <MemberSelect members={members} value={note.callerId} onChange={(id) => void patch({ callerId: id })} placeholder="No caller" />
            </div>
            <div className="meta-block">
              <label htmlFor="drawer-assigned">Assigned To</label>
              <MemberSelect id="drawer-assigned" members={members} value={note.assignedToId} onChange={(id) => void patch({ assignedToId: id, claimedBy: members.find((m) => m.id === id)?.name ?? "" })} />
            </div>
            <div className="meta-block">
              <label>Project</label>
              <input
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
              <label>Assignment Group (optional)</label>
              <select
                value={note.audience}
                onChange={(e) => void patch({ audience: e.target.value })}
              >
                <option value="">No group</option>
                {groups.map((g) => <option key={g.id} value={g.name}>{g.name}</option>)}
              </select>
            </div>
            <div className="meta-block" style={{ gridColumn: "1 / -1" }}>
              <label>Watch List</label>
              <WatchListPicker members={members} value={note.watchList} onChange={(ids) => void patch({ watchList: ids })} />
            </div>
          </div>

          <div className="row space-between" style={{ marginBottom: 8 }}>
            <strong>Description</strong>
            {!editing ? (
              <button type="button" className="secondary sm" onClick={() => setEditing(true)}>Edit</button>
            ) : (
              <div className="row">
                <button type="button" className="sm" onClick={() => void saveEdits()} disabled={saving}>
                  <Save size={13} /> Save
                </button>
                <button type="button" className="secondary sm" onClick={() => { setEditing(false); setTitle(note.title); setBody(note.body); }}>
                  Cancel
                </button>
              </div>
            )}
          </div>

          {editing ? (
            <>
              <textarea value={body} onChange={(e) => setBody(e.target.value)} />
              <div className="field" style={{ marginTop: 10 }}>
                <label>Tags</label>
                <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
              </div>
            </>
          ) : (
            <MarkdownView body={note.body} onToggleCheck={(index) => void toggleCheck(index)} />
          )}

          {!editing && note.tags.length > 0 && (
            <div className="row" style={{ marginTop: 12 }}>
              {note.tags.map((tag) => (
                <button key={tag} type="button" className="pill" onClick={() => onFilter({ tag })}>
                  #{tag}
                </button>
              ))}
            </div>
          )}

          <div className="activity-panel">
            <div className="row space-between" style={{ marginBottom: 8 }}>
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
                    <div className="row" style={{ gap: 6 }}>
                      <span className="pill accent">{item.actorName || item.actorHandle || "System"}</span>
                      <span className="pill">{item.kind.replaceAll("_", " ")}</span>
                      <span className="muted">{formatStamp(item.createdAt)}</span>
                    </div>
                    <div style={{ marginTop: 4 }}>{item.summary}</div>
                    {item.body && <div className="activity-body">{item.body}</div>}
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="field" style={{ marginTop: 16 }}>
            <label>Work note / comment</label>
            <textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a work note. Caller and Watch List are notified unless you are the actor." />
            <button
              type="button"
              className="secondary sm"
              disabled={!comment.trim()}
              onClick={() => {
                void patch({ comment }).then(() => setComment(""));
              }}
            >
              Add comment
            </button>
          </div>

          <div className="card" style={{ marginTop: 16, marginBottom: 0 }}>
            <h3>Record metadata</h3>
            <div className="muted">ID: {note.id}</div>
            <div className="muted">Source: {note.source || "—"}</div>
            <div className="muted">Folder: {note.folder || "—"}</div>
            <div className="muted">Created: {formatStamp(note.createdAt)}</div>
            <div className="muted">Updated: {formatStamp(note.updatedAt)}</div>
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
          {note.trashedAt ? (
            <button type="button" className="secondary" onClick={() => void onRestore(note)}>
              <Archive size={14} /> Restore
            </button>
          ) : confirmTrash ? (
            <>
              <button type="button" className="danger" onClick={() => void onTrash(note)}>Confirm archive</button>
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
