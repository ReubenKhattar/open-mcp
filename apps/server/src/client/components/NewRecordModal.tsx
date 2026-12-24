import { useState } from "react";
import { X } from "lucide-react";
import type { AssignmentGroup, NoteKind, NotePriority, ProjectRecord } from "../api";

export function NewRecordModal({
  defaultProject,
  projects,
  groups,
  onClose,
  onCreate,
}: {
  defaultProject: string;
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  onClose: () => void;
  onCreate: (payload: {
    title: string;
    body: string;
    project: string;
    kind: NoteKind;
    audience: string;
    tags: string[];
    priority: NotePriority;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [project, setProject] = useState(defaultProject || "Inbox");
  const [kind, setKind] = useState<NoteKind>("handoff");
  const [audience, setAudience] = useState("");
  const [priority, setPriority] = useState<NotePriority>("normal");
  const [tagsText, setTagsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      await onCreate({
        title,
        body,
        project,
        kind,
        audience,
        priority,
        tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create record");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="modal-panel" role="dialog" aria-labelledby="new-record-title">
        <div className="modal-head">
          <div>
            <h2 id="new-record-title">New Record</h2>
            <p className="muted">Create a note, task, checklist, or handoff.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <form className="modal-body" onSubmit={handleSubmit}>
          {error && <div className="error-banner">{error}</div>}
          <div className="field">
            <label>Title</label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Short descriptive title" />
          </div>
          <div className="row">
            <div className="field">
              <label>Kind</label>
              <select value={kind} onChange={(e) => setKind(e.target.value as NoteKind)}>
                <option value="handoff">Handoff</option>
                <option value="task">Task</option>
                <option value="note">Note</option>
              </select>
            </div>
            <div className="field">
              <label>Priority</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value as NotePriority)}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>
          </div>
          <div className="row">
            <div className="field">
              <label>Project</label>
              <input list="new-project-options" value={project} onChange={(e) => setProject(e.target.value)} />
              <datalist id="new-project-options">
                {projects.filter((p) => !p.archivedAt).map((p) => (
                  <option key={p.id} value={p.name} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label>Assignment Group</label>
              <input
                list="new-group-options"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                required={kind === "handoff"}
                placeholder={kind === "handoff" ? "Required for handoffs" : "Optional"}
              />
              <datalist id="new-group-options">
                {groups.map((g) => (
                  <option key={g.id} value={g.name} />
                ))}
              </datalist>
            </div>
          </div>
          <div className="field">
            <label>Body (Markdown, checklists supported)</label>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={"Context and next steps...\n- [ ] First checklist item"}
            />
          </div>
          <div className="field">
            <label>Tags</label>
            <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="comma, separated, tags" />
          </div>
          <div className="row space-between">
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
            <button type="submit" disabled={saving}>{saving ? "Creating…" : "Create Record"}</button>
          </div>
        </form>
      </div>
    </>
  );
}
