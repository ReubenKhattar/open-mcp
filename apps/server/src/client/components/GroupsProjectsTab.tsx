import { useMemo, useState } from "react";
import { FolderKanban, Plus, Trash2, Users } from "lucide-react";
import { apiFetch, type AssignmentGroup, type BoardNote, type ProjectRecord } from "../api";

export function GroupsProjectsTab({
  groups,
  projects,
  notes,
  onReload,
  onOpenBoard,
}: {
  groups: AssignmentGroup[];
  projects: ProjectRecord[];
  notes: BoardNote[];
  onReload: () => Promise<void>;
  onOpenBoard: (slice: { group?: string; project?: string }) => void;
}) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [gName, setGName] = useState("");
  const [gDesc, setGDesc] = useState("");
  const [gUrl, setGUrl] = useState("");
  const [gBearer, setGBearer] = useState("");
  const [pName, setPName] = useState("");
  const [pDesc, setPDesc] = useState("");

  const activeNotes = useMemo(() => notes.filter((n) => !n.trashedAt), [notes]);

  function countForGroup(name: string) {
    return activeNotes.filter((n) => n.audience.toLowerCase() === name.toLowerCase()).length;
  }
  function countForProject(name: string) {
    return activeNotes.filter((n) => n.project.toLowerCase() === name.toLowerCase()).length;
  }

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/groups", {
        method: "POST",
        body: JSON.stringify({
          name: gName,
          description: gDesc,
          webhookUrl: gUrl || undefined,
          webhookBearer: gBearer || undefined,
        }),
      });
      setGName("");
      setGDesc("");
      setGUrl("");
      setGBearer("");
      setNotice("Assignment group created.");
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create group");
    }
  }

  async function handleDeleteGroup(id: string) {
    setError("");
    try {
      await apiFetch(`/api/groups/${id}`, { method: "DELETE" });
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete group");
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: pName, description: pDesc }),
      });
      setPName("");
      setPDesc("");
      setNotice("Project saved.");
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save project");
    }
  }

  async function handleArchiveProject(id: string) {
    setError("");
    try {
      await apiFetch(`/api/projects/${id}/archive`, { method: "POST" });
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to archive project");
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Groups & Projects</h2>
          <p>Click a group or project to open the Board already filtered to that slice.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="grid-2">
        <div className="card">
          <h2><Users size={16} /> Assignment Groups</h2>
          <form onSubmit={handleCreateGroup}>
            <div className="field">
              <label>Group Name</label>
              <input value={gName} onChange={(e) => setGName(e.target.value)} placeholder="e.g. Engineering" required />
            </div>
            <div className="field">
              <label>Description</label>
              <input value={gDesc} onChange={(e) => setGDesc(e.target.value)} placeholder="What this queue handles" />
            </div>
            <div className="field">
              <label>Webhook URL (optional)</label>
              <input value={gUrl} onChange={(e) => setGUrl(e.target.value)} placeholder="https://example.com/hook" />
            </div>
            <div className="field">
              <label>Webhook Bearer (optional)</label>
              <input type="password" value={gBearer} onChange={(e) => setGBearer(e.target.value)} />
            </div>
            <button type="submit"><Plus size={14} /> Add Group</button>
          </form>
        </div>
        <div className="card">
          <h2><FolderKanban size={16} /> Projects</h2>
          <form onSubmit={handleCreateProject}>
            <div className="field">
              <label>Project Name</label>
              <input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="e.g. Core API" required />
            </div>
            <div className="field">
              <label>Description</label>
              <input value={pDesc} onChange={(e) => setPDesc(e.target.value)} />
            </div>
            <button type="submit"><Plus size={14} /> Create Project</button>
          </form>
        </div>
      </div>

      <div className="table-panel" style={{ marginBottom: 12 }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Group</th>
                <th>Records</th>
                <th>Webhook</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groups.length === 0 ? (
                <tr><td colSpan={4} className="muted">No assignment groups yet.</td></tr>
              ) : groups.map((g) => (
                <tr key={g.id} className="clickable-row" onClick={() => onOpenBoard({ group: g.name })}>
                  <td>
                    <strong>{g.name}</strong>
                    <div className="muted">{g.description || g.slug}</div>
                  </td>
                  <td><span className="pill accent">{countForGroup(g.name)}</span></td>
                  <td className="muted">{g.webhookUrl || "—"}</td>
                  <td>
                    <button type="button" className="danger sm" onClick={(e) => { e.stopPropagation(); void handleDeleteGroup(g.id); }}>
                      <Trash2 size={12} /> Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="table-panel">
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Records</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {projects.length === 0 ? (
                <tr><td colSpan={4} className="muted">No projects registered yet.</td></tr>
              ) : projects.map((p) => (
                <tr key={p.id} className="clickable-row" onClick={() => onOpenBoard({ project: p.name })}>
                  <td>
                    <strong>{p.name}</strong>
                    <div className="muted">{p.description || p.slug}</div>
                  </td>
                  <td><span className="pill accent">{countForProject(p.name)}</span></td>
                  <td>{p.archivedAt ? <span className="pill warn">Archived</span> : <span className="pill ok">Active</span>}</td>
                  <td>
                    {!p.archivedAt && (
                      <button type="button" className="secondary sm" onClick={(e) => { e.stopPropagation(); void handleArchiveProject(p.id); }}>
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
