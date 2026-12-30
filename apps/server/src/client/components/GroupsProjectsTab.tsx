import { useMemo, useState } from "react";
import { FolderKanban, Plus, Send, Trash2, Users } from "lucide-react";
import { apiFetch, versionHeaders, type AssignmentGroup, type BoardNote, type DirectoryMember, type ProjectRecord } from "../api";

export function GroupsProjectsTab({
  groups,
  projects,
  notes,
  members,
  actorId,
  onReload,
  onOpenBoard,
}: {
  groups: AssignmentGroup[];
  projects: ProjectRecord[];
  notes: BoardNote[];
  members: DirectoryMember[];
  actorId: string;
  onReload: () => Promise<void>;
  onOpenBoard: (slice: { group?: string; project?: string }) => void;
}) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [gName, setGName] = useState("");
  const [gDesc, setGDesc] = useState("");
  const [gUrl, setGUrl] = useState("");
  const [gBearer, setGBearer] = useState("");
  const [gSigning, setGSigning] = useState("");
  const [gLabels, setGLabels] = useState("");
  const [shownSecret, setShownSecret] = useState("");
  const [pName, setPName] = useState("");
  const [pDesc, setPDesc] = useState("");
  const [addMember, setAddMember] = useState<Record<string, string>>({});
  const [editingProject, setEditingProject] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [ping, setPing] = useState<Record<string, string>>({});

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
      const saved = await apiFetch<{ signingSecret?: string }>("/api/groups", {
        method: "POST",
        body: JSON.stringify({
          name: gName,
          description: gDesc,
          webhookUrl: gUrl || undefined,
          webhookBearer: gBearer || undefined,
          webhookSigningSecret: gSigning || undefined,
          webhookLabels: gLabels.split(",").map((item) => item.trim()).filter(Boolean),
        }),
      });
      if (saved.signingSecret) setShownSecret(saved.signingSecret);
      setGName("");
      setGDesc("");
      setGUrl("");
      setGBearer("");
      setGSigning("");
      setGLabels("");
      setNotice("Assignment group created.");
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create group");
    }
  }

  async function handleDeleteGroup(id: string) {
    setError("");
    try {
      const group = groups.find((item) => item.id === id);
      await apiFetch(`/api/groups/${id}`, { method: "DELETE", headers: versionHeaders(group?.version) });
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete group");
    }
  }

  async function handleAddMember(groupId: string) {
    const memberId = addMember[groupId];
    if (!memberId) return;
    setError("");
    try {
      const group = groups.find((item) => item.id === groupId);
      await apiFetch(`/api/groups/${groupId}/members`, {
        method: "POST",
        headers: versionHeaders(group?.version),
        body: JSON.stringify({ memberId }),
      });
      setAddMember((prev) => ({ ...prev, [groupId]: "" }));
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add group member");
    }
  }

  async function handleRemoveMember(groupId: string, memberId: string) {
    setError("");
    try {
      const group = groups.find((item) => item.id === groupId);
      await apiFetch(`/api/groups/${groupId}/members/${memberId}`, { method: "DELETE", headers: versionHeaders(group?.version) });
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove group member");
    }
  }

  async function handleTestGroup(group: AssignmentGroup) {
    setPing((prev) => ({ ...prev, [group.id]: "Pinging…" }));
    try {
      const result = await apiFetch<{ ok: boolean; status?: number; latencyMs: number; text: string }>(
        `/api/groups/${group.id}/test-webhook`,
        { method: "POST", body: JSON.stringify({ actor_id: actorId || undefined }) },
      );
      setPing((prev) => ({
        ...prev,
        [group.id]: `${result.ok ? "OK" : "Failed"} · HTTP ${result.status ?? "n/a"} · ${result.latencyMs}ms`,
      }));
    } catch (err) {
      setPing((prev) => ({ ...prev, [group.id]: err instanceof Error ? err.message : "Ping failed" }));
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

  async function handleSaveProject(id: string) {
    setError("");
    try {
      const current = projects.find((project) => project.id === id);
      await apiFetch(`/api/projects/${id}`, {
        method: "PATCH",
        headers: versionHeaders(current?.version),
        body: JSON.stringify({ name: editName, description: editDesc }),
      });
      setEditingProject(null);
      setNotice("Project updated.");
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update project");
    }
  }

  async function handleArchiveProject(id: string) {
    setError("");
    try {
      const current = projects.find((project) => project.id === id);
      await apiFetch(`/api/projects/${id}/archive`, { method: "POST", headers: versionHeaders(current?.version) });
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
          <p>Assignment Groups keep a Directory roster. Click a group or project to open the Board already filtered to that slice.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}
      {shownSecret && (
        <div className="success-banner">
          <strong>Copy this signing secret now (shown once):</strong>
          <pre className="code-block">{shownSecret}</pre>
          <button type="button" className="secondary sm" onClick={() => setShownSecret("")}>Dismiss</button>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <h2><Users size={16} /> Assignment Groups</h2>
          <form onSubmit={handleCreateGroup}>
            <div className="field">
              <label htmlFor="group-name">Group Name</label>
              <input id="group-name" value={gName} onChange={(e) => setGName(e.target.value)} placeholder="e.g. Engineering" required />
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
            <div className="field">
              <label>HMAC signing secret (optional)</label>
              <input type="password" value={gSigning} onChange={(e) => setGSigning(e.target.value)} />
            </div>
            <div className="field">
              <label>Label subscriptions (optional)</label>
              <input value={gLabels} onChange={(e) => setGLabels(e.target.value)} placeholder="for:local-agent, -watchdog" />
            </div>
            <button type="submit"><Plus size={14} /> Add Group</button>
          </form>
        </div>
        <div className="card">
          <h2><FolderKanban size={16} /> Projects</h2>
          <form onSubmit={handleCreateProject}>
            <div className="field">
              <label htmlFor="project-name">Project Name</label>
              <input id="project-name" value={pName} onChange={(e) => setPName(e.target.value)} placeholder="e.g. Core API" required />
            </div>
            <div className="field">
              <label>Description</label>
              <input value={pDesc} onChange={(e) => setPDesc(e.target.value)} />
            </div>
            <button type="submit"><Plus size={14} /> Create Project</button>
          </form>
        </div>
      </div>

      <div className="group-card-grid">
        {groups.length === 0 ? (
          <p className="muted">No assignment groups yet.</p>
        ) : groups.map((g) => {
          const roster = g.members ?? [];
          const available = members.filter((m) => !roster.some((item) => item.id === m.id));
          return (
            <article key={g.id} className="card group-card">
              <div className="row space-between">
                <button type="button" className="linkish" onClick={() => onOpenBoard({ group: g.name })}>
                  <strong>{g.name}</strong>
                </button>
                <span className="pill accent">{countForGroup(g.name)}</span>
              </div>
              <div className="muted">{g.description || g.slug}</div>
              <div className="muted" style={{ marginTop: 6 }}>{g.webhookUrl || "No group webhook"}{g.hasWebhookSigningSecret ? " · signing set" : ""}{g.webhookLabels?.length ? ` · ${g.webhookLabels.join(", ")}` : ""}</div>
              {g.lanHttpGrandfathered && <span className="pill warn">LAN http – grandfathered</span>}
              {ping[g.id] && <div className="muted" style={{ marginTop: 4 }}>{ping[g.id]}</div>}
              <div className="row" style={{ marginTop: 10 }}>
                {roster.length === 0 ? <span className="muted">No members yet</span> : roster.map((member) => (
                  <span key={member.id} className="chip active">
                    {member.name}
                    <button type="button" className="chip-x" aria-label={`Remove ${member.name} from ${g.name}`} onClick={() => void handleRemoveMember(g.id, member.id)}>×</button>
                  </span>
                ))}
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                <select
                  aria-label={`Add member to ${g.name}`}
                  value={addMember[g.id] ?? ""}
                  onChange={(e) => setAddMember((prev) => ({ ...prev, [g.id]: e.target.value }))}
                >
                  <option value="">Add Directory member</option>
                  {available.map((m) => (
                    <option key={m.id} value={m.id}>{m.name} (@{m.handle})</option>
                  ))}
                </select>
                <button type="button" className="secondary sm" onClick={() => void handleAddMember(g.id)} disabled={!addMember[g.id]}>Add</button>
                {g.webhookUrl && (
                  <button type="button" className="secondary sm" onClick={() => void handleTestGroup(g)}>
                    <Send size={12} /> Test Ping
                  </button>
                )}
                <button type="button" className="danger sm" onClick={() => void handleDeleteGroup(g.id)}>
                  <Trash2 size={12} /> Delete
                </button>
              </div>
            </article>
          );
        })}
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
                    {editingProject === p.id ? (
                      <div onClick={(e) => e.stopPropagation()}>
                        <input value={editName} onChange={(e) => setEditName(e.target.value)} aria-label="Project name" />
                        <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} aria-label="Project description" style={{ marginTop: 6 }} />
                      </div>
                    ) : (
                      <>
                        <strong>{p.name}</strong>
                        <div className="muted">{p.description || p.slug}</div>
                      </>
                    )}
                  </td>
                  <td><span className="pill accent">{countForProject(p.name)}</span></td>
                  <td>{p.archivedAt ? <span className="pill warn">Archived</span> : <span className="pill ok">Active</span>}</td>
                  <td>
                    <div className="row" onClick={(e) => e.stopPropagation()}>
                      {editingProject === p.id ? (
                        <>
                          <button type="button" className="sm" onClick={() => void handleSaveProject(p.id)}>Save</button>
                          <button type="button" className="secondary sm" onClick={() => setEditingProject(null)}>Cancel</button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="secondary sm"
                          onClick={() => {
                            setEditingProject(p.id);
                            setEditName(p.name);
                            setEditDesc(p.description);
                          }}
                        >
                          Edit
                        </button>
                      )}
                      {!p.archivedAt && (
                        <button type="button" className="secondary sm" onClick={() => void handleArchiveProject(p.id)}>
                          Archive
                        </button>
                      )}
                    </div>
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
