import { useEffect, useState } from "react";
import { Archive, RotateCcw, Save, Trash2, X } from "lucide-react";
import type { AssignmentGroup, BoardNote, NoteKind, NotePriority, ProjectRecord } from "../api";
import { displayStatus, formatStamp, shortId, toggleChecklistLine } from "../lib/display";
import { MarkdownView } from "../lib/markdown";
import { GroupPill, KindPill, PriorityPill, ProjectPill, StatusPill } from "./Pills";

export function RecordDrawer({
  note,
  projects,
  groups,
  onClose,
  onPatch,
  onTrash,
  onRestore,
  onFilter,
}: {
  note: BoardNote;
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  onClose: () => void;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onTrash: (note: BoardNote) => Promise<void>;
  onRestore: (note: BoardNote) => Promise<void>;
  onFilter: (patch: Partial<{ project: string; group: string; kind: string; status: string; priority: string; tag: string }>) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [tagsText, setTagsText] = useState(note.tags.join(", "));
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setTitle(note.title);
    setBody(note.body);
    setTagsText(note.tags.join(", "));
    setEditing(false);
    setConfirmTrash(false);
    setError("");
  }, [note.id, note.updatedAt, note.title, note.body, note.tags]);

  async function saveEdits() {
    setSaving(true);
    setError("");
    try {
      await onPatch(note.id, {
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
    await onPatch(note.id, { body: next });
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
                  if (next === "in_progress") void onPatch(note.id, { status: "in_progress", claimedBy: note.claimedBy || "web-ui" });
                  else if (next === "done") void onPatch(note.id, { status: "done" });
                  else void onPatch(note.id, { status: "open", claimedBy: "" });
                }}
              >
                <option value="open">Open</option>
                <option value="in_progress">In Progress</option>
                <option value="done">Done</option>
              </select>
            </div>
            <div className="meta-block">
              <label>Priority</label>
              <select
                value={note.priority || "normal"}
                onChange={(e) => void onPatch(note.id, { priority: e.target.value as NotePriority })}
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
            <div className="meta-block">
              <label>Kind</label>
              <select value={note.kind} onChange={(e) => void onPatch(note.id, { kind: e.target.value as NoteKind })}>
                <option value="note">Note</option>
                <option value="task">Task</option>
                <option value="handoff">Handoff</option>
              </select>
            </div>
            <div className="meta-block">
              <label>Assigned / Claimed By</label>
              <input
                defaultValue={note.claimedBy}
                key={`${note.id}-claimed-${note.claimedBy}`}
                placeholder="Unassigned"
                onBlur={(e) => {
                  if (e.target.value !== note.claimedBy) void onPatch(note.id, { claimedBy: e.target.value });
                }}
              />
            </div>
            <div className="meta-block">
              <label>Project</label>
              <input
                list="drawer-projects"
                defaultValue={note.project}
                key={`${note.id}-project-${note.project}`}
                onBlur={(e) => {
                  if (e.target.value !== note.project) void onPatch(note.id, { project: e.target.value });
                }}
              />
              <datalist id="drawer-projects">
                {projects.map((p) => <option key={p.id} value={p.name} />)}
              </datalist>
            </div>
            <div className="meta-block">
              <label>Assignment Group</label>
              <input
                list="drawer-groups"
                defaultValue={note.audience}
                key={`${note.id}-group-${note.audience}`}
                onBlur={(e) => {
                  if (e.target.value !== note.audience) void onPatch(note.id, { audience: e.target.value });
                }}
              />
              <datalist id="drawer-groups">
                {groups.map((g) => <option key={g.id} value={g.name} />)}
              </datalist>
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
            <button type="button" className="secondary" onClick={() => void onPatch(note.id, { status: "in_progress", claimedBy: note.claimedBy || "web-ui" })}>
              Claim
            </button>
          )}
          {status !== "done" && (
            <button type="button" onClick={() => void onPatch(note.id, { status: "done" })}>Complete</button>
          )}
          {(status === "done" || status === "in_progress") && (
            <button type="button" className="secondary" onClick={() => void onPatch(note.id, { status: "reopen" })}>
              <RotateCcw size={14} /> Reopen
            </button>
          )}
          {note.claimedBy && (
            <button type="button" className="secondary" onClick={() => void onPatch(note.id, { claimedBy: "" })}>
              Unclaim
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
