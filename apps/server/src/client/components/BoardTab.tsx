import { useEffect, useState } from "react";
import { apiFetch, type AssignmentGroup, type BoardNote, type ProjectRecord } from "../api";

export function BoardTab({ defaultProject }: { defaultProject: string }) {
  const [notes, setNotes] = useState<BoardNote[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [groups, setGroups] = useState<AssignmentGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showComposer, setShowComposer] = useState(false);

  // Filters
  const [filterProject, setFilterProject] = useState("");
  const [filterGroup, setFilterGroup] = useState("");
  const [filterKind, setFilterKind] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [search, setSearch] = useState("");
  const [includeTrashed, setIncludeTrashed] = useState(false);

  // Composer
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [project, setProject] = useState(defaultProject || "Inbox");
  const [kind, setKind] = useState<"note" | "handoff" | "task">("handoff");
  const [audience, setAudience] = useState("");
  const [tagsText, setTagsText] = useState("");

  // Edit mode
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await apiFetch<{
        notes: BoardNote[];
        projects: ProjectRecord[];
        groups: AssignmentGroup[];
      }>(`/api/board?includeTrashed=${includeTrashed}`);
      setNotes(data.notes);
      setProjects(data.projects);
      setGroups(data.groups);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load board");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [includeTrashed]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/board", {
        method: "POST",
        body: JSON.stringify({
          title,
          body,
          project: project || defaultProject,
          folder: kind === "handoff" ? "Handoff" : "Notes",
          kind,
          audience: audience || undefined,
          tags: tagsText
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      setTitle("");
      setBody("");
      setTagsText("");
      setShowComposer(false);
      setNotice("Card created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create note");
    }
  }

  async function patchNote(id: string, patch: Record<string, unknown>) {
    setError("");
    try {
      await apiFetch(`/api/board/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update note");
    }
  }

  async function trashOrRestore(note: BoardNote) {
    setError("");
    try {
      const action = note.trashedAt ? "restore" : "trash";
      await apiFetch(`/api/board/${note.id}/${action}`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleExport() {
    try {
      const data = await apiFetch<unknown>("/api/board/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `open-mcp-board-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed");
    }
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setNotice("");
    try {
      const parsed = JSON.parse(await file.text()) as { notes?: unknown[] } | unknown[];
      const list = Array.isArray(parsed) ? parsed : parsed.notes ?? [];
      const res = await apiFetch<{ imported: number; updated: number; skipped: number }>("/api/board/import", {
        method: "POST",
        body: JSON.stringify({ notes: list }),
      });
      setNotice(`Import finished: ${res.imported} imported, ${res.updated} updated, ${res.skipped} skipped.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      e.target.value = "";
    }
  }

  const activeNotes = notes.filter((n) => !n.trashedAt);
  const openHandoffs = activeNotes.filter((n) => n.kind !== "note" && (n.status === "open" || !n.status)).length;
  const claimedCount = activeNotes.filter((n) => n.status === "claimed").length;
  const doneCount = activeNotes.filter((n) => n.status === "done").length;

  const filtered = notes.filter((n) => {
    if (filterProject && n.project.toLowerCase() !== filterProject.toLowerCase()) return false;
    if (filterGroup && n.audience.toLowerCase() !== filterGroup.toLowerCase()) return false;
    if (filterKind && n.kind !== filterKind) return false;
    if (filterStatus && (n.status || "open") !== filterStatus) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${n.title} ${n.body} ${n.project} ${n.audience} ${n.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const activeProjects = projects.filter((p) => !p.archivedAt);

  return (
    <div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">Active Cards</div>
          <div className="stat-value">{activeNotes.length}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Open Queue</div>
          <div className="stat-value" style={{ color: "#93c5fd" }}>{openHandoffs}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">In Progress</div>
          <div className="stat-value" style={{ color: "#fde68a" }}>{claimedCount}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Completed</div>
          <div className="stat-value" style={{ color: "#86efac" }}>{doneCount}</div>
        </div>
      </div>

      <div className="card">
        <div className="row space-between" style={{ marginBottom: showComposer ? "0.9rem" : "0.75rem" }}>
          <h2 style={{ margin: 0 }}>Board</h2>
          <div className="row">
            <button type="button" onClick={() => setShowComposer((v) => !v)}>
              {showComposer ? "Close Composer" : "+ New Card"}
            </button>
            <button type="button" className="secondary" onClick={handleExport}>
              Export
            </button>
            <label className="btn-label secondary" style={{ margin: 0 }}>
              Import
              <input type="file" accept="application/json" style={{ display: "none" }} onChange={handleImport} />
            </label>
          </div>
        </div>

        {showComposer && (
          <form onSubmit={handleCreate} style={{ paddingBottom: "1rem", marginBottom: "1rem", borderBottom: "1px solid var(--border)" }}>
            <div className="row">
              <div className="field" style={{ flex: 2 }}>
                <label>Title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short descriptive title" required />
              </div>
              <div className="field">
                <label>Project</label>
                <input
                  list="project-options"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  placeholder={defaultProject}
                />
                <datalist id="project-options">
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.name} />
                  ))}
                </datalist>
              </div>
              <div className="field">
                <label>Kind</label>
                <select value={kind} onChange={(e) => setKind(e.target.value as "note" | "handoff" | "task")}>
                  <option value="handoff">Handoff</option>
                  <option value="task">Task</option>
                  <option value="note">Note</option>
                </select>
              </div>
              <div className="field">
                <label>Assignment Group (for)</label>
                <input
                  list="group-options"
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                  placeholder={kind === "handoff" ? "Required for handoffs" : "Optional"}
                  required={kind === "handoff"}
                />
                <datalist id="group-options">
                  {groups.map((g) => (
                    <option key={g.id} value={g.name} />
                  ))}
                </datalist>
              </div>
            </div>
            <div className="field">
              <label>Body (Markdown)</label>
              <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Full note or handoff details..." />
            </div>
            <div className="row space-between">
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="Tags (comma separated)"
                style={{ flex: 1, minWidth: 180 }}
              />
              <button type="submit">Create Card</button>
            </div>
          </form>
        )}

        <div className="filter-grid">
          <input
            className="search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search titles, bodies, tags..."
          />
          <select value={filterProject} onChange={(e) => setFilterProject(e.target.value)}>
            <option value="">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
          <select value={filterGroup} onChange={(e) => setFilterGroup(e.target.value)}>
            <option value="">All Groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.name}>
                {g.name}
              </option>
            ))}
          </select>
          <select value={filterKind} onChange={(e) => setFilterKind(e.target.value)}>
            <option value="">All Kinds</option>
            <option value="handoff">Handoff</option>
            <option value="task">Task</option>
            <option value="note">Note</option>
          </select>
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="open">Open</option>
            <option value="claimed">Claimed</option>
            <option value="done">Done</option>
          </select>
          <label className="row muted" style={{ gap: "0.35rem", paddingLeft: "0.25rem" }}>
            <input
              type="checkbox"
              checked={includeTrashed}
              onChange={(e) => setIncludeTrashed(e.target.checked)}
              style={{ minHeight: "auto" }}
            />
            Trash
          </label>
        </div>
      </div>

      {loading ? (
        <p className="muted">Loading board...</p>
      ) : filtered.length === 0 ? (
        <div className="card muted">No cards match the current filters. Click "+ New Card" above or leave a handoff via MCP.</div>
      ) : (
        filtered.map((note) => (
          <div key={note.id} className="note-card">
            <div className="row space-between">
              <div className="row">
                <span className="note-title">{note.title}</span>
                <span className="pill accent">{note.project || "Inbox"}</span>
                <span className="pill">{note.kind}</span>
                {note.audience && <span className="pill warn">for: {note.audience}</span>}
                {note.status && (
                  <span className={`pill ${note.status === "done" ? "ok" : note.status === "claimed" ? "warn" : ""}`}>
                    {note.status}
                    {note.claimedBy ? ` · ${note.claimedBy}` : ""}
                  </span>
                )}
                {note.trashedAt && <span className="pill danger">trashed</span>}
              </div>
              <span className="muted">{new Date(note.updatedAt).toLocaleString()}</span>
            </div>

            {editingId === note.id ? (
              <div style={{ marginTop: "0.65rem" }}>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  style={{ width: "100%", marginBottom: "0.5rem" }}
                />
                <textarea value={editBody} onChange={(e) => setEditBody(e.target.value)} />
                <div className="row" style={{ marginTop: "0.5rem" }}>
                  <button
                    type="button"
                    onClick={async () => {
                      await patchNote(note.id, { title: editTitle, body: editBody });
                      setEditingId(null);
                    }}
                  >
                    Save
                  </button>
                  <button type="button" className="secondary" onClick={() => setEditingId(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="note-body">{note.body || "(empty)"}</div>
            )}

            <div className="row space-between" style={{ marginTop: "0.5rem" }}>
              <div className="row">
                {note.tags.map((t) => (
                  <span key={t} className="pill">
                    #{t}
                  </span>
                ))}
                {note.source && <span className="muted">from {note.source}</span>}
              </div>
              <div className="row">
                {editingId !== note.id && (
                  <button
                    type="button"
                    className="secondary sm"
                    onClick={() => {
                      setEditingId(note.id);
                      setEditTitle(note.title);
                      setEditBody(note.body);
                    }}
                  >
                    Edit
                  </button>
                )}
                {note.kind !== "note" && note.status !== "claimed" && note.status !== "done" && (
                  <button
                    type="button"
                    className="secondary sm"
                    onClick={() => patchNote(note.id, { status: "claimed", claimedBy: "web-ui" })}
                  >
                    Claim
                  </button>
                )}
                {note.kind !== "note" && note.status !== "done" && (
                  <button type="button" className="secondary sm" onClick={() => patchNote(note.id, { status: "done" })}>
                    Complete
                  </button>
                )}
                {note.kind !== "note" && (note.status === "done" || note.status === "claimed") && (
                  <button
                    type="button"
                    className="secondary sm"
                    onClick={() => patchNote(note.id, { status: "open", claimedBy: "" })}
                  >
                    Reopen
                  </button>
                )}
                <button type="button" className="danger sm" onClick={() => trashOrRestore(note)}>
                  {note.trashedAt ? "Restore" : "Trash"}
                </button>
              </div>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
