import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { AssignmentGroup, DirectoryMember, NoteKind, NotePriority, ProjectRecord } from "../api";
import { fromDatetimeLocal } from "../lib/display";
import { MemberSelect, WatchListPicker } from "./MemberSelect";

export function NewRecordModal({
  defaultProject,
  projects,
  groups,
  members,
  actingAsId,
  notes = [],
  onClose,
  onCreate,
}: {
  defaultProject: string;
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  actingAsId: string;
  notes?: { id: string; title: string }[];
  onClose: () => void;
  onCreate: (payload: {
    title: string;
    body: string;
    project: string;
    kind: NoteKind;
    audience: string;
    tags: string[];
    priority: NotePriority;
    callerId: string;
    assignedToId: string;
    watchList: string[];
    actor_id?: string;
    dueAt?: string;
    slaAt?: string;
    parentId?: string;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [project, setProject] = useState(defaultProject || "Inbox");
  const [kind, setKind] = useState<NoteKind>("handoff");
  const [audience, setAudience] = useState("");
  const [priority, setPriority] = useState<NotePriority>("normal");
  const [tagsText, setTagsText] = useState("");
  const [callerId, setCallerId] = useState(actingAsId);
  const [assignedToId, setAssignedToId] = useState("");
  const [watchList, setWatchList] = useState<string[]>([]);
  const [dueLocal, setDueLocal] = useState("");
  const [slaLocal, setSlaLocal] = useState("");
  const [parentId, setParentId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const submitRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    const apply = () => {
      if (!panelRef.current || !viewport) return;
      const phone = window.matchMedia("(max-width: 820px)").matches;
      panelRef.current.style.height = `${Math.min(viewport.height, window.innerHeight)}px`;
      panelRef.current.style.maxHeight = `${viewport.height}px`;
      if (phone) {
        panelRef.current.style.top = `${viewport.offsetTop}px`;
        panelRef.current.style.left = "0";
        panelRef.current.style.right = "0";
        panelRef.current.style.width = "100%";
        panelRef.current.style.transform = "none";
      }
      submitRef.current?.scrollIntoView({ block: "nearest" });
    };
    apply();
    viewport?.addEventListener("resize", apply);
    viewport?.addEventListener("scroll", apply);
    return () => {
      viewport?.removeEventListener("resize", apply);
      viewport?.removeEventListener("scroll", apply);
    };
  }, []);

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
        callerId,
        assignedToId,
        watchList,
        actor_id: actingAsId || undefined,
        dueAt: fromDatetimeLocal(dueLocal) || undefined,
        slaAt: fromDatetimeLocal(slaLocal) || undefined,
        parentId: parentId || undefined,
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
      <div ref={panelRef} className="modal-panel" role="dialog" aria-labelledby="new-record-title">
        <div className="modal-head">
          <div>
            <h2 id="new-record-title">New Record</h2>
            <p className="muted">Set Caller and Assigned To from the Directory. Assignment Group is optional.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <form className="modal-body" onSubmit={handleSubmit}>
          {error && <div className="error-banner">{error}</div>}
          <div className="field">
            <label htmlFor="new-record-title-input">Title</label>
            <input
              id="new-record-title-input"
              type="text"
              inputMode="text"
              enterKeyHint="next"
              autoCapitalize="sentences"
              autoCorrect="on"
              spellCheck={true}
              autoComplete="off"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              placeholder="Short descriptive title"
            />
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
              <label>Caller</label>
              <MemberSelect members={members} value={callerId} onChange={setCallerId} placeholder="Acting user" />
            </div>
            <div className="field">
              <label htmlFor="new-record-assigned">Assigned To</label>
              <MemberSelect
                id="new-record-assigned"
                members={members}
                value={assignedToId}
                onChange={setAssignedToId}
                placeholder={kind === "handoff" ? "Required for 1-to-1 handoffs" : "Unassigned"}
              />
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
              <label>Assignment Group (optional)</label>
              <select value={audience} onChange={(e) => setAudience(e.target.value)}>
                <option value="">No group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.name}>{g.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="new-record-due">Due Date</label>
              <input id="new-record-due" type="datetime-local" inputMode="none" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={dueLocal} onChange={(e) => setDueLocal(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="new-record-sla">SLA</label>
              <input id="new-record-sla" type="datetime-local" value={slaLocal} onChange={(e) => setSlaLocal(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="new-record-parent">Parent record (optional)</label>
            <select id="new-record-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
              <option value="">No parent</option>
              {notes.map((item) => (
                <option key={item.id} value={item.id}>{item.title}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Watch List</label>
            <WatchListPicker members={members} value={watchList} onChange={setWatchList} />
          </div>
          <div className="field">
            <label>Body (Markdown, checklists supported)</label>
            <textarea
              inputMode="text"
              enterKeyHint="enter"
              autoCapitalize="sentences"
              autoCorrect="on"
              spellCheck={true}
              autoComplete="off"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={"Context and next steps...\n- [ ] First checklist item"}
            />
          </div>
          <div className="field">
            <label>Tags</label>
            <input type="text" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="comma, separated, tags" />
          </div>
          <div className="row space-between">
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
            <button ref={submitRef} type="submit" disabled={saving || (kind === "handoff" && !assignedToId && !audience)}>{saving ? "Creating…" : "Create Record"}</button>
          </div>
        </form>
      </div>
    </>
  );
}
