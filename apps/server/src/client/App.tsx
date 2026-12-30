import { useEffect, useMemo, useRef, useState } from "react";
import { ACTING_AS_KEY, apiFetch, setUnauthorizedHandler, versionHeaders, type AppConfig, type BoardNote, type BoardPayload, type DirectoryMember } from "./api";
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
  const [confirmPassword, setConfirmPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [authError, setAuthError] = useState("");
  const [sessions, setSessions] = useState<{ id: string; userAgent: string; lastSeenAt: string; current?: boolean }[]>([]);
  const [healthy, setHealthy] = useState(true);
  const [live, setLive] = useState(false);
  const [theme, setTheme] = useState<ThemePreference>(() => readThemePreference());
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
  const [denylistWarning, setDenylistWarning] = useState("");
  const landedRef = useRef(Boolean(viewFromHash()));
  const [filters, setFilters] = useState<BoardFilters>({ ...EMPTY_FILTERS, slice: sliceForView(viewFromHash() ?? "board") });
  const [viewMode, setViewMode] = useState<"table" | "kanban">("table");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedVersions, setSelectedVersions] = useState<Record<string, number>>({});
  const [showNew, setShowNew] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceLoadId = useRef(0);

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
    const loadId = ++workspaceLoadId.current;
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
      if (loadId !== workspaceLoadId.current) return { board, keys };
      setNotes(board.notes);
      setProjects(board.projects);
      setGroups(board.groups.map((g) => ({ ...g, members: g.members ?? [] })));
      setMembers(board.members ?? []);
      setKeyCount(keys.keys.filter((k) => k.status === "active").length);
      setHealthy(Boolean(health.ok));
      setRefreshToken((n) => n + 1);
      void apiFetch<{ denylistWarning?: string | null }>("/api/settings")
        .then((data) => setDenylistWarning(data.denylistWarning || ""))
        .catch(() => undefined);
      if (!landedRef.current && !viewFromHash()) {
        const setupDone = (board.members?.length ?? 0) > 0 || keys.keys.some((k) => k.status === "active");
        selectView(setupDone ? "board" : "setup");
        landedRef.current = true;
        setLanded(true);
      }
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
      if (loadId !== workspaceLoadId.current) return null;
      setHealthy(false);
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load workspace");
      return null;
    } finally {
      if (loadId === workspaceLoadId.current) setLoading(false);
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
    const dropToLogin = () => {
      setNotes([]);
      setSelectedId(null);
      setSessions([]);
      void loadConfig();
    };
    setUnauthorizedHandler(dropToLogin);
    const onHash = () => {
      const next = viewFromHash();
      if (next) selectView(next);
    };
    const onFocus = () => {
      void loadConfig();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadConfig();
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      setUnauthorizedHandler(null);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    if (!config?.authenticated) return;
    const timer = window.setInterval(() => {
      void loadConfig();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [config?.authenticated]);

  useEffect(() => {
    if (!config || (config.authRequired && !config.authenticated)) return;
    void (async () => {
      const loaded = await loadWorkspace();
      if (!loaded || landedRef.current) return;
      if (viewFromHash()) {
        landedRef.current = true;
        setLanded(true);
        return;
      }
      const setupDone = (loaded.board.members?.length ?? 0) > 0 || loaded.keys.keys.some((k) => k.status === "active");
      selectView(setupDone ? "board" : "setup");
      landedRef.current = true;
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
        // Catch mutations that landed while the stream was still connecting.
        void loadWorkspace(filters.includeTrashed, true);
      };
      source.onerror = () => {
        setLive(false);
        source?.close();
        void loadConfig();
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
  }, [mobileOpen, showNew, selectedId, selectedIds.length]);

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

  async function handleSetPassword(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    try {
      await apiFetch("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ password, confirm: confirmPassword, currentPassword }),
      });
      setPassword("");
      setConfirmPassword("");
      setCurrentPassword("");
      await loadConfig();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Failed to save password");
    }
  }

  async function handleSetupCode(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    try {
      await apiFetch("/api/auth/setup-code", {
        method: "POST",
        body: JSON.stringify({ code: setupCode }),
      });
      setSetupCode("");
      await loadConfig();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Invalid setup code");
    }
  }

  async function loadSessions() {
    try {
      const data = await apiFetch<{ sessions: { id: string; userAgent: string; lastSeenAt: string; current?: boolean }[] }>("/api/sessions");
      setSessions(data.sessions);
    } catch {
      setSessions([]);
    }
  }

  async function handleLogoutAll() {
    await apiFetch("/api/sessions", { method: "DELETE" });
    await loadConfig();
  }

  async function handleLogoutDevice(id: string, current?: boolean) {
    await apiFetch(`/api/sessions/${id}`, { method: "DELETE" });
    if (current) {
      await loadConfig();
      return;
    }
    await loadSessions();
  }

  async function patchNote(id: string, patch: Record<string, unknown>, version?: number) {
    const current = notes.find((note) => note.id === id);
    try {
      await apiFetch(`/api/board/${id}`, {
        method: "PATCH",
        headers: versionHeaders(version ?? current?.version),
        body: JSON.stringify({ ...patch, actor_id: actingAsId || undefined }),
      });
      await loadWorkspace();
    } catch (err) {
      throw err;
    }
  }

  async function trashNote(note: BoardNote) {
    await apiFetch(`/api/board/${note.id}/trash`, {
      method: "POST",
      headers: versionHeaders(note.version),
      body: JSON.stringify({ actor_id: actingAsId || undefined }),
    });
    setSelectedId(null);
    await loadWorkspace();
  }

  async function restoreNote(note: BoardNote) {
    await apiFetch(`/api/board/${note.id}/restore`, {
      method: "POST",
      headers: versionHeaders(note.version),
      body: JSON.stringify({ actor_id: actingAsId || undefined }),
    });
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
          <p>No admin password is configured, so the Board UI and admin API are closed. A phone or Tailscale Serve request is not treated as local.</p>
          {authError && <div className="error-banner">{authError}</div>}
          {config.canSetPassword ? (
            <form onSubmit={handleSetPassword}>
              <div className="field">
                <label htmlFor="new-password">New admin password</label>
                <input id="new-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} />
              </div>
              <div className="field">
                <label htmlFor="confirm-password">Confirm password</label>
                <input id="confirm-password" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12} />
              </div>
              <button type="submit">Set admin password</button>
            </form>
          ) : (
            <form onSubmit={handleSetupCode}>
              <p>On the PC that holds the data directory, run <code>pnpm run admin:setup-code</code> and enter the single-use code here.</p>
              <div className="field">
                <label htmlFor="setup-code">Setup code</label>
                <input id="setup-code" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} required />
              </div>
              <button type="submit">Continue</button>
            </form>
          )}
          <ol className="locked-steps">
            <li>Or set <code>ADMIN_PASSWORD</code> in <code>.env</code> and restart.</li>
            <li>Agents keep using an <code>omcp_</code> API key on <code>/mcp</code>, not the admin password.</li>
          </ol>
        </div>
      </div>
    );
  }

  if (config.authRequired && !config.authenticated) {
    return (
      <div className="login-shell">
        <div className="card login-card">
          <h2>{appTitle} — Sign In</h2>
          <p className="muted">Enter the admin password. Agents use an <code>omcp_</code> API key, not this password.</p>
          {authError && <div className="error-banner">{authError}</div>}
          <form onSubmit={handleLogin}>
            <div className="field">
              <label htmlFor="admin-password">Admin Password</label>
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
        <main className="workspace-body">
          {config.hostAllowlistPending && (
            <div className="error-banner" role="alert">
              {config.hostAllowlistWarning || "Register the tailnet or Public URL host. Until then this upgrade accepts any Host."}
            </div>
          )}
          {config.insecureOpenAdmin && (
            <div className="error-banner insecure-admin-banner" role="alert">
              Admin is open without a password.
              <form onSubmit={handleSetPassword} className="row" style={{ marginTop: "0.5rem" }}>
                <input type="password" placeholder="New password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} required />
                <input type="password" placeholder="Confirm password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} minLength={12} required />
                <button type="submit">Set admin password</button>
              </form>
            </div>
          )}
          {config.passwordConfigured && (
            <div className="card" style={{ marginBottom: "0.75rem" }}>
              <h3>Security</h3>
              <form onSubmit={handleSetPassword}>
                <div className="field">
                  <label htmlFor="current-password">Current password</label>
                  <input id="current-password" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="change-password">New password</label>
                  <input id="change-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} required />
                </div>
                <div className="field">
                  <label htmlFor="change-confirm">Confirm password</label>
                  <input id="change-confirm" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} minLength={12} required />
                </div>
                <button type="submit">Change password</button>
              </form>
              <div className="row" style={{ marginTop: "0.75rem" }}>
                <button type="button" className="secondary" onClick={() => void loadSessions()}>Show devices</button>
                <button type="button" className="secondary" onClick={() => void handleLogoutAll()}>End all sessions</button>
              </div>
              {sessions.length > 0 && (
                <ul>
                  {sessions.map((session) => (
                    <li key={session.id}>
                      {session.current ? "This device" : session.userAgent || session.id} · {session.lastSeenAt}
                      {" "}
                      <button type="button" className="secondary" onClick={() => void handleLogoutDevice(session.id, session.current)}>
                        Sign out
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {error && <div className="error-banner">{error}</div>}
          {denylistWarning && (
            <div className="error-banner" role="status">
              {denylistWarning}
            </div>
          )}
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
              onSelectedIds={(ids) => {
                setSelectedIds(ids);
                setSelectedVersions((prev) => {
                  const next: Record<string, number> = {};
                  for (const id of ids) next[id] = prev[id] ?? notes.find((note) => note.id === id)?.version ?? 1;
                  return next;
                });
              }}
              onBulk={async (action) => {
                const expected_versions = Object.fromEntries(
                  selectedIds.map((id) => [id, selectedVersions[id] ?? notes.find((note) => note.id === id)?.version ?? 1]),
                );
                const result = await apiFetch<{
                  notes: BoardNote[];
                  results: { id: string; status: "updated" | "conflict"; current?: BoardNote }[];
                }>("/api/board/bulk", {
                  method: "POST",
                  body: JSON.stringify({ ids: selectedIds, expected_versions, ...action, actor_id: actingAsId || undefined }),
                });
                const conflicts = (result.results ?? []).filter((item) => item.status === "conflict");
                setSelectedIds([]);
                await loadWorkspace();
                if (conflicts.length > 0) {
                  setError(
                    conflicts
                      .map((item) => `${item.current?.title || item.id} changed while you were editing.`)
                      .join(" "),
                  );
                }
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
          onReload={() => loadWorkspace().then(() => undefined)}
          onTrash={trashNote}
          onRestore={restoreNote}
          onOpen={setSelectedId}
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
