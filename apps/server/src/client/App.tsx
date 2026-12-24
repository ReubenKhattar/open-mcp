import { useEffect, useMemo, useState } from "react";
import { apiFetch, type AppConfig, type BoardNote, type BoardPayload } from "./api";
import { BoardWorkspace, EMPTY_FILTERS, type BoardFilters } from "./components/BoardWorkspace";
import { GroupsProjectsTab } from "./components/GroupsProjectsTab";
import { HeaderBar } from "./components/HeaderBar";
import { KeysConnectTab } from "./components/KeysConnectTab";
import { NewRecordModal } from "./components/NewRecordModal";
import { RecordDrawer } from "./components/RecordDrawer";
import { SetupTab } from "./components/SetupTab";
import { Sidebar, type ViewId } from "./components/Sidebar";
import { WebhooksTab } from "./components/WebhooksTab";
import { isQueueItem } from "./lib/display";

const VALID_VIEWS: ViewId[] = ["setup", "board", "queue", "groups", "keys", "webhooks"];

function viewFromHash(): ViewId | null {
  const hash = window.location.hash.replace(/^#/, "").toLowerCase() as ViewId;
  return VALID_VIEWS.includes(hash) ? hash : null;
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
  const [keyCount, setKeyCount] = useState(0);
  const [hookCount, setHookCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<BoardFilters>(EMPTY_FILTERS);
  const [viewMode, setViewMode] = useState<"table" | "kanban">("table");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);

  const appTitle = config ? `${config.serverName} · ${config.appName}` : "open-mcp · Board";

  function selectView(next: ViewId) {
    setView(next);
    if (window.location.hash !== `#${next}`) {
      window.history.replaceState(null, "", `#${next}`);
    }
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
      const [board, keys, hooks, health] = await Promise.all([
        apiFetch<BoardPayload>(`/api/board?includeTrashed=${includeTrashed}`),
        apiFetch<{ keys: { status: string }[] }>("/api/keys"),
        apiFetch<{ hooks: unknown[] }>("/api/hooks"),
        apiFetch<{ ok: boolean }>("/api/health"),
      ]);
      setNotes(board.notes);
      setProjects(board.projects);
      setGroups(board.groups);
      setKeyCount(keys.keys.filter((k) => k.status === "active").length);
      setHookCount(hooks.hooks.length);
      setHealthy(Boolean(health.ok));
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
      if (next) setView(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!config || (config.authRequired && !config.authenticated)) return;
    void (async () => {
      const loaded = await loadWorkspace();
      if (!loaded || landed) return;
      const setupDone = loaded.board.groups.length > 0 || loaded.keys.keys.some((k) => k.status === "active");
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
    await apiFetch(`/api/board/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
    await loadWorkspace();
  }

  async function trashNote(note: BoardNote) {
    await apiFetch(`/api/board/${note.id}/trash`, { method: "POST" });
    setSelectedId(null);
    await loadWorkspace();
  }

  async function restoreNote(note: BoardNote) {
    await apiFetch(`/api/board/${note.id}/restore`, { method: "POST" });
    await loadWorkspace();
  }

  const selected = notes.find((n) => n.id === selectedId) ?? null;
  const counts = useMemo(() => ({
    board: notes.filter((n) => !n.trashedAt).length,
    queue: notes.filter(isQueueItem).length,
    groups: groups.length,
    keys: keyCount,
    webhooks: hookCount,
  }), [notes, groups.length, keyCount, hookCount]);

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
          onSearch={(value) => {
            setFilters((prev) => ({ ...prev, search: value }));
            if (view !== "board" && view !== "queue") selectView("board");
          }}
          onNewRecord={() => {
            setShowNew(true);
            if (view !== "board" && view !== "queue") selectView("board");
          }}
          onOpenMobileNav={() => setMobileOpen(true)}
          onLogout={() => void handleLogout()}
        />
        <main className="workspace-body">
          {error && <div className="error-banner">{error}</div>}
          {(view === "board" || view === "queue") && (
            <BoardWorkspace
              title={view === "queue" ? "Queue / Handoffs" : "Board"}
              subtitle={view === "queue" ? "Open and in-progress handoffs waiting for a person or agent." : "Dense list of notes, tasks, and handoffs."}
              notes={notes}
              projects={projects}
              groups={groups}
              filters={filters}
              viewMode={viewMode}
              selectedId={selectedId}
              queueOnly={view === "queue"}
              loading={loading}
              onFilters={setFilters}
              onViewMode={setViewMode}
              onOpen={setSelectedId}
            />
          )}
          {view === "groups" && (
            <GroupsProjectsTab
              groups={groups}
              projects={projects}
              notes={notes}
              onReload={() => loadWorkspace().then(() => undefined)}
              onOpenBoard={(slice) => {
                setFilters({ ...EMPTY_FILTERS, project: slice.project ?? "", group: slice.group ?? "" });
                selectView("board");
              }}
            />
          )}
          {view === "keys" && <KeysConnectTab mcpUrl={config.mcpUrl} serverName={config.serverName} />}
          {view === "webhooks" && <WebhooksTab />}
          {view === "setup" && (
            <SetupTab
              config={config}
              onGoToBoard={() => selectView("board")}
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
          onClose={() => setSelectedId(null)}
          onPatch={patchNote}
          onTrash={trashNote}
          onRestore={restoreNote}
          onFilter={(patch) => {
            setFilters((prev) => ({ ...prev, ...patch }));
            selectView("board");
          }}
        />
      )}

      {showNew && (
        <NewRecordModal
          defaultProject={config.defaultProject}
          projects={projects}
          groups={groups}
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
