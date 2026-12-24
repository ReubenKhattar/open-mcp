import { useEffect, useMemo, useState } from "react";
import { ACTING_AS_KEY, apiFetch, type AppConfig, type BoardNote, type BoardPayload, type DirectoryMember } from "./api";
import { BoardWorkspace, EMPTY_FILTERS, type BoardFilters } from "./components/BoardWorkspace";
import { DirectoryTab } from "./components/DirectoryTab";
import { GroupsProjectsTab } from "./components/GroupsProjectsTab";
import { HeaderBar } from "./components/HeaderBar";
import { KeysConnectTab } from "./components/KeysConnectTab";
import { NewRecordModal } from "./components/NewRecordModal";
import { RecordDrawer } from "./components/RecordDrawer";
import { SetupTab } from "./components/SetupTab";
import { Sidebar, type ViewId } from "./components/Sidebar";
import { isQueueItem } from "./lib/display";

const VALID_VIEWS: ViewId[] = ["setup", "board", "queue", "assigned", "opened", "unassigned", "mygroups", "directory", "groups", "keys", "webhooks"];

function viewFromHash(): ViewId | null {
  const hash = window.location.hash.replace(/^#/, "").toLowerCase();
  if (hash === "webhooks") return "directory";
  return VALID_VIEWS.includes(hash as ViewId) ? (hash as ViewId) : null;
}

function sliceForView(view: ViewId): BoardFilters["slice"] {
  if (view === "assigned" || view === "opened" || view === "unassigned" || view === "mygroups") return view;
  return "";
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [view, setView] = useState<ViewId>(viewFromHash() ?? "setup");
  const [landed, setLanded] = useState(Boolean(viewFromHash()));
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [healthy, setHealthy] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notes, setNotes] = useState<BoardNote[]>([]);
  const [projects, setProjects] = useState<BoardPayload["projects"]>([]);
  const [groups, setGroups] = useState<BoardPayload["groups"]>([]);
  const [members, setMembers] = useState<DirectoryMember[]>([]);
  const [actingAsId, setActingAsId] = useState(() => localStorage.getItem(ACTING_AS_KEY) ?? "");
  const [keyCount, setKeyCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<BoardFilters>({ ...EMPTY_FILTERS, slice: sliceForView(viewFromHash() ?? "board") });
  const [viewMode, setViewMode] = useState<"table" | "kanban">("table");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);

  const appTitle = config ? `${config.serverName} · ${config.appName}` : "open-mcp · Board";

  function selectView(next: ViewId) {
    const resolved = next === "webhooks" ? "directory" : next;
    setView(resolved);
    setFilters((prev) => ({ ...prev, slice: sliceForView(resolved) }));
    if (window.location.hash !== `#${resolved}`) {
      window.history.replaceState(null, "", `#${resolved}`);
    }
  }

  function setActingAs(id: string) {
    setActingAsId(id);
    if (id) localStorage.setItem(ACTING_AS_KEY, id);
    else localStorage.removeItem(ACTING_AS_KEY);
  }

  async function loadConfig() {
    const data = await apiFetch<AppConfig>("/api/config");
    setConfig(data);
    document.title = `${data.serverName} · ${data.appName}`;
  }

  async function loadWorkspace(includeTrashed = filters.includeTrashed) {
    setLoading(true);
    setError("");
    try {
      const [board, keys, health] = await Promise.all([
        apiFetch<BoardPayload>(`/api/board?includeTrashed=${includeTrashed}`),
        apiFetch<{ keys: { status: string }[] }>("/api/keys"),
        apiFetch<{ ok: boolean }>("/api/health"),
      ]);
      setNotes(board.notes);
      setProjects(board.projects);
      setGroups(board.groups.map((g) => ({ ...g, members: g.members ?? [] })));
      setMembers(board.members ?? []);
      setKeyCount(keys.keys.filter((k) => k.status === "active").length);
      setHealthy(Boolean(health.ok));
      if (!actingAsId && board.members?.[0]) {
        const stored = localStorage.getItem(ACTING_AS_KEY);
        const next = stored && board.members.some((m) => m.id === stored)
          ? stored
          : board.members.find((m) => m.role.toLowerCase() === "owner")?.id
            ?? board.members.find((m) => m.kind === "user")?.id
            ?? board.members[0].id;
        setActingAs(next);
      }
      return { board, keys };
    } catch (err) {
      setHealthy(false);
      setError(err instanceof Error ? err.message : "Failed to load workspace");
      return null;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadConfig();
    const onHash = () => {
      const next = viewFromHash();
      if (next) selectView(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!config || (config.authRequired && !config.authenticated)) return;
    void (async () => {
      const loaded = await loadWorkspace();
      if (!loaded || landed) return;
      const setupDone = (loaded.board.members?.length ?? 0) > 0 || loaded.keys.keys.some((k) => k.status === "active");
      selectView(setupDone ? "board" : "setup");
      setLanded(true);
    })();
  }, [config?.authenticated, filters.includeTrashed]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    try {
      await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setPassword("");
      await loadConfig();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Login failed");
    }
  }

  async function handleLogout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    await loadConfig();
  }

  async function patchNote(id: string, patch: Record<string, unknown>) {
    await apiFetch(`/api/board/${id}`, { method: "PATCH", body: JSON.stringify({ ...patch, actor_id: actingAsId || undefined }) });
    await loadWorkspace();
  }

  async function trashNote(note: BoardNote) {
    await apiFetch(`/api/board/${note.id}/trash`, { method: "POST", body: JSON.stringify({ actor_id: actingAsId || undefined }) });
    setSelectedId(null);
    await loadWorkspace();
  }

  async function restoreNote(note: BoardNote) {
    await apiFetch(`/api/board/${note.id}/restore`, { method: "POST", body: JSON.stringify({ actor_id: actingAsId || undefined }) });
    await loadWorkspace();
  }

  const selected = notes.find((n) => n.id === selectedId) ?? null;
  const activeNotes = notes.filter((n) => !n.trashedAt);
  const myGroupIds = useMemo(
    () => (actingAsId ? groups.filter((g) => (g.members ?? []).some((m) => m.id === actingAsId)).map((g) => g.id) : []),
    [groups, actingAsId],
  );
  const counts = useMemo(() => ({
    board: activeNotes.length,
    queue: notes.filter(isQueueItem).length,
    assigned: actingAsId ? activeNotes.filter((n) => n.assignedToId === actingAsId).length : 0,
    opened: actingAsId ? activeNotes.filter((n) => n.callerId === actingAsId).length : 0,
    unassigned: activeNotes.filter((n) => !n.assignedToId && !n.claimedBy).length,
    mygroups: myGroupIds.length ? activeNotes.filter((n) => n.groupId && myGroupIds.includes(n.groupId)).length : 0,
    directory: members.length,
    groups: groups.length,
    keys: keyCount,
  }), [notes, members.length, groups.length, keyCount, actingAsId, activeNotes.length, myGroupIds]);

  const boardView = view === "board" || view === "queue" || view === "assigned" || view === "opened" || view === "unassigned" || view === "mygroups";
  const boardTitle =
    view === "queue" ? "Queue / Handoffs"
      : view === "assigned" ? "Assigned to Me"
        : view === "opened" ? "Opened by Me"
          : view === "mygroups" ? "My Groups' Work"
            : view === "unassigned" ? "Unassigned"
              : "Board";
  const boardSubtitle =
    view === "queue" ? "Open and in-progress handoffs waiting for a Directory member or optional group."
      : view === "assigned" ? "Records whose Assigned To matches the current Acting as member."
        : view === "opened" ? "Records whose Caller matches the current Acting as member."
          : view === "mygroups" ? "Records assigned to any Assignment Group the current Acting as member belongs to."
            : view === "unassigned" ? "Records with no Assigned To member."
              : "Dense list of notes, tasks, and handoffs with Caller and Assigned To.";

  if (!config) {
    return <div className="login-shell"><p className="muted">Loading workspace…</p></div>;
  }

  if (config.authRequired && !config.authenticated) {
    return (
      <div className="login-shell">
        <div className="card login-card">
          <h2>{appTitle} — Sign In</h2>
          <p className="muted">Admin protection is enabled for this deployment.</p>
          {authError && <div className="error-banner">{authError}</div>}
          <form onSubmit={handleLogin}>
            <div className="field">
              <label>Admin Password / Token</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button type="submit" style={{ width: "100%" }}>Sign In</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="app-frame">
      <Sidebar
        appTitle={appTitle}
        view={view}
        counts={counts}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onSelect={selectView}
        onToggleCollapsed={() => setCollapsed((v) => !v)}
        onCloseMobile={() => setMobileOpen(false)}
      />
      <div className="workspace">
        <HeaderBar
          appTitle={appTitle}
          view={view}
          search={filters.search}
          healthy={healthy}
          authRequired={config.authRequired}
          members={members}
          actingAsId={actingAsId}
          onActingAs={setActingAs}
          onSearch={(value) => {
            setFilters((prev) => ({ ...prev, search: value }));
            if (!boardView) selectView("board");
          }}
          onNewRecord={() => {
            setShowNew(true);
            if (!boardView) selectView("board");
          }}
          onOpenMobileNav={() => setMobileOpen(true)}
          onLogout={() => void handleLogout()}
        />
        <main className="workspace-body">
          {error && <div className="error-banner">{error}</div>}
          {boardView && (
            <BoardWorkspace
              title={boardTitle}
              subtitle={boardSubtitle}
              notes={notes}
              projects={projects}
              groups={groups}
              members={members}
              filters={{ ...filters, slice: sliceForView(view) }}
              viewMode={viewMode}
              selectedId={selectedId}
              queueOnly={view === "queue"}
              actingAsId={actingAsId}
              myGroupIds={myGroupIds}
              loading={loading}
              onFilters={setFilters}
              onViewMode={setViewMode}
              onOpen={setSelectedId}
            />
          )}
          {view === "directory" && (
            <DirectoryTab members={members} actorId={actingAsId} onReload={() => loadWorkspace().then(() => undefined)} />
          )}
          {view === "groups" && (
            <GroupsProjectsTab
              groups={groups}
              projects={projects}
              notes={notes}
              members={members}
              actorId={actingAsId}
              onReload={() => loadWorkspace().then(() => undefined)}
              onOpenBoard={(slice) => {
                setFilters({ ...EMPTY_FILTERS, project: slice.project ?? "", group: slice.group ?? "" });
                selectView("board");
              }}
            />
          )}
          {view === "keys" && <KeysConnectTab mcpUrl={config.mcpUrl} serverName={config.serverName} members={members} />}
          {view === "setup" && (
            <SetupTab
              config={config}
              members={members}
              onReload={() => loadWorkspace().then(() => undefined)}
              onGoToBoard={() => selectView("board")}
              onGoToDirectory={() => selectView("directory")}
              onGoToKeys={() => selectView("keys")}
            />
          )}
        </main>
      </div>

      {selected && (
        <RecordDrawer
          note={selected}
          projects={projects}
          groups={groups}
          members={members}
          actorId={actingAsId}
          onClose={() => setSelectedId(null)}
          onPatch={patchNote}
          onTrash={trashNote}
          onRestore={restoreNote}
          onFilter={(patch) => {
            setFilters((prev) => ({ ...prev, ...patch, slice: "" }));
            selectView("board");
          }}
        />
      )}

      {showNew && (
        <NewRecordModal
          defaultProject={config.defaultProject}
          projects={projects}
          groups={groups}
          members={members}
          actingAsId={actingAsId}
          onClose={() => setShowNew(false)}
          onCreate={async (payload) => {
            await apiFetch("/api/board", {
              method: "POST",
              body: JSON.stringify({
                ...payload,
                folder: payload.kind === "handoff" ? "Handoff" : "Notes",
                source: "web-ui",
              }),
            });
            await loadWorkspace();
          }}
        />
      )}
    </div>
  );
}
