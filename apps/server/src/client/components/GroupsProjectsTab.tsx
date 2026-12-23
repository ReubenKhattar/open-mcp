import { useEffect, useState } from "react";
import { apiFetch, type AssignmentGroup, type ProjectRecord } from "../api";

export function GroupsProjectsTab() {
  const [groups, setGroups] = useState<AssignmentGroup[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [gName, setGName] = useState("");
  const [gDesc, setGDesc] = useState("");
  const [gUrl, setGUrl] = useState("");
  const [gBearer, setGBearer] = useState("");

  const [pName, setPName] = useState("");
  const [pDesc, setPDesc] = useState("");

  async function load() {
    setError("");
    try {
      const [gRes, pRes] = await Promise.all([
        apiFetch<{ groups: AssignmentGroup[] }>("/api/groups"),
        apiFetch<{ projects: ProjectRecord[] }>("/api/projects?includeArchived=true"),
      ]);
      setGroups(gRes.groups);
      setProjects(pRes.projects);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    }
  }

  useEffect(() => {
    void load();
  }, []);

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
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create group");
    }
  }

  async function handleDeleteGroup(id: string) {
    setError("");
    try {
      await apiFetch(`/api/groups/${id}`, { method: "DELETE" });
      await load();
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
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save project");
    }
  }

  async function handleArchiveProject(id: string) {
    setError("");
    try {
      await apiFetch(`/api/projects/${id}/archive`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to archive project");
    }
  }

  return (
    <div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="grid-2">
        <div className="card">
          <h2>Assignment Groups</h2>
          <p className="muted">
            First-class queues for agents, teams, or people. Optional per-group webhooks only fire when a note is assigned to that group.
          </p>
          <form onSubmit={handleCreateGroup} style={{ marginBottom: "1rem" }}>
            <div className="field">
              <label>Group Name</label>
              <input value={gName} onChange={(e) => setGName(e.target.value)} placeholder="e.g. Engineering, QA, Design" required />
            </div>
            <div className="field">
              <label>Description</label>
              <input value={gDesc} onChange={(e) => setGDesc(e.target.value)} placeholder="What this queue handles" />
            </div>
            <div className="field">
              <label>Per-Group Webhook URL (optional)</label>
              <input value={gUrl} onChange={(e) => setGUrl(e.target.value)} placeholder="https://example.com/hook" />
            </div>
            <div className="field">
              <label>Webhook Bearer Secret (optional, encrypted at rest)</label>
              <input type="password" value={gBearer} onChange={(e) => setGBearer(e.target.value)} placeholder="Bearer token" />
            </div>
            <button type="submit">Add Assignment Group</button>
          </form>

          {groups.length === 0 ? (
            <p className="muted">No assignment groups yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Webhook</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.id}>
                      <td>
                        <strong>{g.name}</strong>
                        <div className="muted">{g.description || g.slug}</div>
                      </td>
                      <td className="muted">
                        {g.webhookUrl ? (
                          <>
                            <div style={{ wordBreak: "break-all" }}>{g.webhookUrl}</div>
                            {g.hasWebhookBearer && <span className="pill ok">Encrypted</span>}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <button type="button" className="danger sm" onClick={() => handleDeleteGroup(g.id)}>
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h2>Projects</h2>
          <p className="muted">Organize notes and handoffs by workspace or initiative. Archived projects keep all existing notes intact.</p>
          <form onSubmit={handleCreateProject} style={{ marginBottom: "1rem" }}>
            <div className="field">
              <label>Project Name</label>
              <input value={pName} onChange={(e) => setPName(e.target.value)} placeholder="e.g. Core API, Mobile App" required />
            </div>
            <div className="field">
              <label>Description</label>
              <input value={pDesc} onChange={(e) => setPDesc(e.target.value)} placeholder="Optional project summary" />
            </div>
            <button type="submit">Create Project</button>
          </form>

          {projects.length === 0 ? (
            <p className="muted">No projects registered yet.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {projects.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.name}</strong>
                        <div className="muted">{p.description || p.slug}</div>
                      </td>
                      <td>
                        {p.archivedAt ? <span className="pill warn">Archived</span> : <span className="pill ok">Active</span>}
                      </td>
                      <td>
                        {!p.archivedAt && (
                          <button type="button" className="secondary sm" onClick={() => handleArchiveProject(p.id)}>
                            Archive
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
