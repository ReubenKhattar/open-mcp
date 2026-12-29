import { useEffect, useMemo, useRef, useState } from "react";
import { ACTING_AS_KEY, apiFetch, type AppConfig, type BoardNote, type BoardPayload, type DirectoryMember } from "./api";
import { BoardWorkspace, EMPTY_FILTERS, type BoardFilters } from "./components/BoardWorkspace";
import { BottomNav } from "./components/BottomNav";
import { DirectoryTab } from "./components/DirectoryTab";
import { GroupsProjectsTab } from "./components/GroupsProjectsTab";
import { HeaderBar } from "./components/HeaderBar";
import { KeysConnectTab } from "./components/KeysConnectTab";
import { MoreSheet } from "./components/MoreSheet";
import { NewRecordModal } from "./components/NewRecordModal";
import { RecordDrawer } from "./components/RecordDrawer";
import { SetupTab } from "./components/SetupTab";
import { Sidebar, type ViewId } from "./components/Sidebar";
import { isQueueItem } from "./lib/display";
import { usePhoneLayout } from "./lib/phone";
import { applyTheme, readThemePreference, type ThemePreference } from "./lib/theme";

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

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [view, setView] = useState<ViewId>(viewFromHash() ?? "setup");
  const [landed, setLanded] = useState(Boolean(viewFromHash()));
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [healthy, setHealthy] = useState(true);
  const [live, setLive] = useState(false);
  const [theme, setTheme] = useState<ThemePreference>(() => readThemePreference());
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [swUpdate, setSwUpdate] = useState(false);
  const [pullLabel, setPullLabel] = useState("");
  const pullStart = useRef<number | null>(null);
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
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const phone = usePhoneLayout();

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

  function changeTheme(next: ThemePreference) {
    setTheme(next);
    applyTheme(next);
  }

  async function loadConfig() {
    const data = await apiFetch<AppConfig>("/api/config");
    setConfig(data);
    document.title = `${data.serverName} · ${data.appName}`;
  }

  async function loadWorkspace(includeTrashed = filters.includeTrashed, silent = false) {
    if (!silent) {
      setLoading(true);
      setError("");
    }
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
      setRefreshToken((n) => n + 1);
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
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load workspace");
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    applyTheme(theme);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readThemePreference() === "system") applyTheme("system");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [theme]);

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

  useEffect(() => {
    if (!config || (config.authRequired && !config.authenticated)) return;
    let source: EventSource | null = null;
    let retry = 1000;
    let timer: number | undefined;
    let closed = false;

    const connect = () => {
      if (closed) return;
      source = new EventSource("/api/events");
      source.onopen = () => {
        retry = 1000;
        setLive(true);
      };
      source.onerror = () => {
        setLive(false);
        source?.close();
        timer = window.setTimeout(connect, retry);
        retry = Math.min(retry * 2, 15000);
      };
      const refresh = () => {
        void loadWorkspace(filters.includeTrashed, true);
      };
      for (const type of ["board", "directory", "groups", "projects", "deliveries", "keys", "record_updated"]) {
        source.addEventListener(type, refresh);
      }
    };
    connect();
    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      source?.close();
    };
  }, [config?.authenticated, filters.includeTrashed]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (moreOpen) {
          setMoreOpen(false);
          return;
        }
        if (mobileOpen) {
          setMobileOpen(false);
          return;
        }
        if (showNew) {
          setShowNew(false);
          return;
        }
        if (selectedId) {
          setSelectedId(null);
          return;
        }
        if (selectedIds.length) setSelectedIds([]);
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        setShowNew(true);
      }
      if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen, moreOpen, showNew, selectedId, selectedIds.length]);

  useEffect(() => {
    const onUpdate = () => setSwUpdate(true);
    window.addEventListener("open-mcp-sw-update", onUpdate);
    return () => window.removeEventListener("open-mcp-sw-update", onUpdate);
  }, []);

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

  if (config.adminLocked) {
    return (
      <div className="login-shell">
        <div className="card login-card locked-card">
          <h2>{appTitle} — Admin locked</h2>
          <p>No admin password is configured, so the Board UI and admin API are closed. Loopback is not treated as trusted: Docker, <code>host.docker.internal</code>, and reverse proxies such as Tailscale Serve can still reach this port.</p>
          <ol className="locked-steps">
            <li>Re-run <code>pnpm run setup</code> to generate <code>ADMIN_PASSWORD</code> in <code>.env</code>, or set <code>ADMIN_PASSWORD</code> yourself.</li>
            <li>Restart the server.</li>
            <li>Sign in with that password. Agents keep using an <code>omcp_</code> API key on <code>/mcp</code>, not the admin password.</li>
          </ol>
          <p className="muted">Windows, macOS, and Linux: set <code>ADMIN_PASSWORD</code> in <code>.env</code>. Docker: set <code>ADMIN_PASSWORD</code> in <code>.env</code> and run <code>docker compose up -d --build</code>. <code>OPEN_MCP_INSECURE_OPEN_ADMIN=1</code> reopens admin without a password and is unsafe.</p>
        </div>
      </div>
    );
  }

  if (config.authRequired && !config.authenticated) {
    return (
      <div className="login-shell">
        <div className="card login-card">
          <h2>{appTitle} — Sign In</h2>
          <p className="muted">Enter the admin password from <code>.env</code> (<code>ADMIN_PASSWORD</code>) or <code>ADMIN_TOKEN</code>. Agents use an <code>omcp_</code> API key, not this password.</p>
          {authError && <div className="error-banner">{authError}</div>}
          <form onSubmit={handleLogin}>
            <div className="field">
              <label htmlFor="admin-password">Admin Password / Token</label>
              <input id="admin-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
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
          live={live}
          theme={theme}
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
          onTheme={changeTheme}
          searchInputRef={searchInputRef}
        />
        <main
          className="workspace-body"
          onTouchStart={(event) => {
            if (event.currentTarget.scrollTop <= 0) pullStart.current = event.touches[0]?.clientY ?? null;
          }}
          onTouchMove={(event) => {
            if (pullStart.current == null) return;
            const delta = (event.touches[0]?.clientY ?? 0) - pullStart.current;
            if (delta > 56) setPullLabel("Release to refresh");
            else if (delta > 12) setPullLabel("Pull to refresh");
          }}
          onTouchEnd={() => {
            if (pullLabel === "Release to refresh") void loadWorkspace(filters.includeTrashed, true);
            pullStart.current = null;
            setPullLabel("");
          }}
        >
          {pullLabel && <div className="pull-refresh" role="status">{pullLabel}</div>}
          {swUpdate && (
            <div className="success-banner" role="status">
              A new Board version is ready.
              <button type="button" className="secondary sm" onClick={() => {
                void navigator.serviceWorker.getRegistration().then((registration) => {
                  registration?.waiting?.postMessage("SKIP_WAITING");
                  window.location.reload();
                });
              }}>Reload</button>
            </div>
          )}
          {config.insecureOpenAdmin && (
            <div className="error-banner insecure-admin-banner" role="alert">
              Insecure open admin is enabled. Anyone who can reach this port can use the Board UI and admin API. Set ADMIN_PASSWORD and unset OPEN_MCP_INSECURE_OPEN_ADMIN.
            </div>
          )}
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
              selectedIds={selectedIds}
              queueOnly={view === "queue"}
              actingAsId={actingAsId}
              myGroupIds={myGroupIds}
              loading={loading}
              onFilters={setFilters}
              onViewMode={setViewMode}
              onOpen={setSelectedId}
              onSelectedIds={setSelectedIds}
              onBulk={async (action) => {
                await apiFetch("/api/board/bulk", {
                  method: "POST",
                  body: JSON.stringify({ ids: selectedIds, ...action, actor_id: actingAsId || undefined }),
                });
                setSelectedIds([]);
                await loadWorkspace();
              }}
            />
          )}
          {view === "directory" && (
            <DirectoryTab members={members} actorId={actingAsId} refreshToken={refreshToken} onReload={() => loadWorkspace().then(() => undefined)} />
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
          {view === "keys" && <KeysConnectTab mcpUrl={config.mcpUrl} serverName={config.serverName} members={members} refreshToken={refreshToken} />}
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
          notes={notes}
          projects={projects}
          groups={groups}
          members={members}
          actorId={actingAsId}
          onClose={() => setSelectedId(null)}
          onPatch={patchNote}
          onTrash={trashNote}
          onRestore={restoreNote}
          onOpen={setSelectedId}
          onFilter={(patch) => {
            setFilters((prev) => ({ ...prev, ...patch, slice: "" }));
            selectView("board");
          }}
        />
      )}

      {phone && (
        <button type="button" className="fab-new" onClick={() => { setShowNew(true); if (!boardView) selectView("board"); }}>
          New Record
        </button>
      )}
      {phone && (
        <BottomNav
          view={view}
          moreOpen={moreOpen}
          onSelect={(next) => {
            setMoreOpen(false);
            selectView(next);
          }}
          onMore={() => setMoreOpen(true)}
        />
      )}
      {phone && moreOpen && (
        <MoreSheet
          view={view}
          members={members}
          actingAsId={actingAsId}
          theme={theme}
          authRequired={config.authRequired}
          onSelect={selectView}
          onActingAs={setActingAs}
          onTheme={changeTheme}
          onLogout={() => void handleLogout()}
          onClose={() => setMoreOpen(false)}
        />
      )}

      {showNew && (
        <NewRecordModal
          defaultProject={config.defaultProject}
          projects={projects}
          groups={groups}
          members={members}
          actingAsId={actingAsId}
          notes={activeNotes.map((note) => ({ id: note.id, title: note.title }))}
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
