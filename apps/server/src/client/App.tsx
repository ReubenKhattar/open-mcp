import { useEffect, useMemo, useRef, useState } from "react";
import {
  ACTING_AS_KEY,
  apiFetch,
  setApiSpaceId,
  setUnauthorizedHandler,
  versionHeaders,
  type AppConfig,
  type BoardNote,
  type BoardPayload,
  type DirectoryMember,
} from "./api";
import { EMPTY_FILTERS, applyBoardFilters, type BoardFilters } from "./components/BoardWorkspace";
import { HeaderBar } from "./components/HeaderBar";
import { NewRecordModal } from "./components/NewRecordModal";
import { RecordDrawer } from "./components/RecordDrawer";
import { BottomTabBar } from "./components/shell/BottomTabBar";
import { BulkBar } from "./components/shell/BulkBar";
import { DesktopSidebar } from "./components/shell/DesktopSidebar";
import { InsecureBanner } from "./components/shell/InsecureBanner";
import { UpdateReadyPrompt } from "./components/shell/UpdateReadyPrompt";
import { PhoneHeader } from "./components/shell/PhoneHeader";
import { Sheet } from "./components/shell/Sheet";
import { isOverdue, isQueueItem } from "./lib/display";
import { openEventStream } from "./lib/events";
import { usePhoneLayout } from "./lib/phone";
import {
  DEFAULT_ROUTE,
  MOVED_NOTE_KEY,
  applyHashRedirect,
  parseRoute,
  writeRoute,
  type AppRoute,
  type AreaId,
  type WorkView,
} from "./lib/routes";
import { confirmDiscardUnsaved } from "./lib/dirty-close";
import { clearClientSession } from "./lib/session-cleanup";
import {
  DEFAULT_SPACE_ID,
  fallbackSpaces,
  readStoredSpaceId,
  writeStoredSpaceId,
  type SpaceRecord,
} from "./lib/space";
import { applyTheme, readThemePreference, type ThemePreference } from "./lib/theme";
import { ConnectScreen } from "./screens/ConnectScreen";
import { FirstRunScreen } from "./screens/FirstRunScreen";
import { MembersScreen } from "./screens/MembersScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { WorkScreen } from "./screens/WorkScreen";
import { strings } from "./strings";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function titleForRoute(route: AppRoute): string {
  if (route.area === "members") return strings.members;
  if (route.area === "connect") return strings.connect;
  if (route.area === "settings") return strings.settings;
  if (route.area === "first-run") return strings.firstRun;
  return strings.work;
}

export function App() {
  const phone = usePhoneLayout();
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(window.location.hash || "#/work"));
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
  const [notes, setNotes] = useState<BoardNote[]>([]);
  const [projects, setProjects] = useState<BoardPayload["projects"]>([]);
  const [groups, setGroups] = useState<BoardPayload["groups"]>([]);
  const [members, setMembers] = useState<DirectoryMember[]>([]);
  const [spaces, setSpaces] = useState<SpaceRecord[]>(fallbackSpaces());
  const [spaceId, setSpaceId] = useState(() => readStoredSpaceId());
  const [actingAsId, setActingAsId] = useState(() => localStorage.getItem(ACTING_AS_KEY) ?? "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [denylistWarning, setDenylistWarning] = useState("");
  const [filters, setFilters] = useState<BoardFilters>({ ...EMPTY_FILTERS });
  const [viewMode, setViewMode] = useState<"table" | "kanban">("table");
  const [openedRecord, setOpenedRecord] = useState<BoardNote | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedVersions, setSelectedVersions] = useState<Record<string, number>>({});
  const [showNew, setShowNew] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [stale, setStale] = useState(false);
  const [offline, setOffline] = useState(() => (typeof navigator === "undefined" ? false : !navigator.onLine));
  const [movedNote, setMovedNote] = useState(false);
  const [spaceSheet, setSpaceSheet] = useState(false);
  const [recordDirty, setRecordDirty] = useState(false);
  const recordDirtyRef = useRef(false);
  const routeRef = useRef<AppRoute | null>(null);
  const [passwordSheet, setPasswordSheet] = useState(false);
  const [firstRunIncomplete, setFirstRunIncomplete] = useState(false);
  const [firstRunReady, setFirstRunReady] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceLoadId = useRef(0);
  const spaceLookup = useRef("");
  const firstRunIncompleteRef = useRef(false);
  const firstRunEpoch = useRef(0);

  const appTitle = config ? `${config.serverName} · ${config.appName}` : strings.appFallback;
  const currentSpace = spaces.find((space) => space.id === spaceId || space.slug === spaceId) ?? spaces[0];
  const showSwitcher = spaces.length > 1;
  const selected = notes.find((note) => note.id === route.recordId) ?? (openedRecord?.id === route.recordId ? openedRecord : null);
  routeRef.current = route;

  function markRecordDirty(dirty: boolean) {
    recordDirtyRef.current = dirty;
    setRecordDirty(dirty);
  }

  function allowLeavingRecord(nextRecordId: string | null): boolean {
    const currentId = routeRef.current?.recordId ?? null;
    if (!currentId || nextRecordId === currentId) return true;
    if (!confirmDiscardUnsaved(recordDirtyRef.current)) return false;
    recordDirtyRef.current = false;
    setRecordDirty(false);
    return true;
  }

  function navigate(next: AppRoute, mode: "push" | "replace" = "push") {
    if (!allowLeavingRecord(next.recordId)) return;
    routeRef.current = next;
    setRoute(next);
    writeRoute(next, mode);
  }

  function selectArea(area: AreaId) {
    navigate({
      ...DEFAULT_ROUTE,
      area,
      spaceSlug: currentSpace?.slug ?? null,
      workView: "all",
    });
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

  function switchSpace(id: string) {
    setSpaceId(id);
    setApiSpaceId(id);
    writeStoredSpaceId(id);
    const space = spaces.find((item) => item.id === id);
    navigate({ ...route, spaceSlug: space?.slug ?? null, recordId: null }, "replace");
    setSpaceSheet(false);
  }

  async function loadConfig() {
    const data = await apiFetch<AppConfig>("/api/config");
    setConfig(data);
    document.title = `${data.serverName} · ${data.appName}`;
  }

  async function loadSpaces() {
    try {
      const data = await apiFetch<{ spaces: SpaceRecord[] }>("/api/spaces");
      if (data.spaces?.length) setSpaces(data.spaces);
    } catch {
      setSpaces(fallbackSpaces());
    }
  }

  async function loadFirstRun() {
    const epoch = firstRunEpoch.current;
    try {
      const data = await apiFetch<{ status?: string; installKind?: string; install_kind?: string }>("/api/first-run");
      if (epoch !== firstRunEpoch.current) return firstRunIncompleteRef.current;
      const status = data.status ?? "done";
      const incomplete = status !== "done" && status !== "skipped";
      firstRunIncompleteRef.current = incomplete;
      setFirstRunIncomplete(incomplete);
      return incomplete;
    } catch {
      if (epoch !== firstRunEpoch.current) return firstRunIncompleteRef.current;
      firstRunIncompleteRef.current = false;
      setFirstRunIncomplete(false);
      return false;
    }
  }

  async function finishFirstRun(status: "skipped" | "done") {
    firstRunEpoch.current += 1;
    firstRunIncompleteRef.current = false;
    setFirstRunIncomplete(false);
    try {
      await apiFetch("/api/first-run", {
        method: "PATCH",
        body: JSON.stringify(status === "done" ? { status, step: "done" } : { status }),
      });
    } catch (err) {
      firstRunIncompleteRef.current = true;
      setFirstRunIncomplete(true);
      throw err;
    }
    navigate({ ...DEFAULT_ROUTE, area: "work" }, "replace");
  }

  async function loadWorkspace(includeTrashed = true, silent = false) {
    const loadId = ++workspaceLoadId.current;
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const [board, health] = await Promise.all([
        apiFetch<BoardPayload>(`/api/board?includeTrashed=${includeTrashed}`),
        apiFetch<{ ok: boolean }>("/api/health"),
      ]);
      if (loadId !== workspaceLoadId.current) return { board };
      setNotes(board.notes);
      setProjects(board.projects);
      setGroups(board.groups.map((g) => ({ ...g, members: g.members ?? [] })));
      setMembers(board.members ?? []);
      setHealthy(Boolean(health.ok));
      setStale(false);
      setRefreshToken((n) => n + 1);
      void apiFetch<{ denylistWarning?: string | null }>("/api/settings")
        .then((data) => setDenylistWarning(data.denylistWarning || ""))
        .catch(() => undefined);
      if (!actingAsId && board.members?.[0]) {
        const stored = localStorage.getItem(ACTING_AS_KEY);
        const next = stored && board.members.some((m) => m.id === stored)
          ? stored
          : board.members.find((m) => m.role.toLowerCase() === "owner")?.id
            ?? board.members.find((m) => m.kind === "user")?.id
            ?? board.members[0].id;
        setActingAs(next);
      }
      return { board };
    } catch (err) {
      if (loadId !== workspaceLoadId.current) return null;
      setHealthy(false);
      setStale(notes.length > 0);
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load workspace");
      return null;
    } finally {
      if (loadId === workspaceLoadId.current) setLoading(false);
    }
  }

  async function clearSessionUi() {
    setNotes([]);
    setProjects([]);
    setGroups([]);
    setMembers([]);
    setSelectedIds([]);
    setLive(false);
    await clearClientSession({ spaceId, dropDrafts: true });
    await loadConfig();
  }

  useEffect(() => {
    setApiSpaceId(spaceId);
  }, [spaceId]);

  useEffect(() => {
    const requested = route.spaceSlug;
    if (!requested) return;
    const match = spaces.find((space) => space.slug === requested || space.id === requested);
    if (!match) {
      if (spaces.length > 0 && spaceLookup.current !== requested) {
        spaceLookup.current = requested;
        void loadSpaces();
      }
      return;
    }
    if (match.id === spaceId) return;
    setSpaceId(match.id);
    setApiSpaceId(match.id);
    writeStoredSpaceId(match.id);
  }, [route.spaceSlug, spaces, spaceId]);

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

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
    const dropToLogin = () => {
      void clearSessionUi();
    };
    setUnauthorizedHandler(dropToLogin);
    void loadConfig();
    const onHash = () => {
      const applied = applyHashRedirect(firstRunIncompleteRef.current);
      if (!allowLeavingRecord(applied.route.recordId)) {
        if (routeRef.current) writeRoute(routeRef.current, "replace");
        return;
      }
      routeRef.current = applied.route;
      setRoute(applied.route);
      if (applied.movedNote && localStorage.getItem(MOVED_NOTE_KEY) !== "1") setMovedNote(true);
    };
    onHash();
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
    if (!config || (config.authRequired && !config.authenticated)) {
      setFirstRunReady(false);
      return;
    }
    void (async () => {
      await loadFirstRun();
      await loadSpaces();
      await loadWorkspace();
      const incoming = window.location.hash;
      const incomplete = firstRunIncompleteRef.current;
      const applied = applyHashRedirect(incomplete);
      if (!incoming || incoming === "#" || incoming === "#/") {
        navigate(incomplete ? { ...DEFAULT_ROUTE, area: "first-run" } : { ...DEFAULT_ROUTE, spaceSlug: currentSpace?.slug ?? "default" }, "replace");
      } else {
        setRoute(applied.route);
      }
      if (firstRunIncompleteRef.current && (!incoming || incoming === "#" || incoming === "#/" || applied.route.area === "first-run")) {
        navigate({ ...DEFAULT_ROUTE, area: "first-run" }, "replace");
      }
      setFirstRunReady(true);
    })();
  }, [config?.authenticated]);

  useEffect(() => {
    if (!config?.authenticated) return;
    const timer = window.setInterval(() => {
      void loadConfig();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [config?.authenticated]);

  useEffect(() => {
    if (!route.recordId) {
      setOpenedRecord(null);
      return;
    }
    if (notes.some((note) => note.id === route.recordId)) {
      setOpenedRecord(null);
      return;
    }
    let cancelled = false;
    void apiFetch<{ note: BoardNote }>(`/api/board/${route.recordId}`)
      .then((data) => {
        if (!cancelled) setOpenedRecord(data.note);
      })
      .catch(() => {
        if (!cancelled) setOpenedRecord(null);
      });
    return () => {
      cancelled = true;
    };
  }, [route.recordId, notes]);

  useEffect(() => {
    if (!config || (config.authRequired && !config.authenticated)) return;
    return openEventStream({
      spaceId,
      onOpen: () => {
        setLive(true);
        void loadWorkspace(true, true);
      },
      onClose: () => {
        setLive(false);
        void loadConfig();
      },
      onEvent: () => {
        void loadWorkspace(true, true);
      },
    });
  }, [config?.authenticated, spaceId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (showNew) {
          setShowNew(false);
          return;
        }
        if (route.recordId) {
          navigate({ ...route, recordId: null });
          return;
        }
        if (selectedIds.length) setSelectedIds([]);
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        setShowNew(true);
        if (route.area !== "work") selectArea("work");
      }
      if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showNew, route, selectedIds.length]);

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
    await clearSessionUi();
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
    const expected = version ?? (typeof patch.version === "number" ? patch.version : current?.version);
    try {
      await apiFetch(`/api/board/${id}`, {
        method: "PATCH",
        headers: versionHeaders(expected),
        body: JSON.stringify({ ...patch, actor_id: actingAsId || undefined }),
      });
      await loadWorkspace();
    } catch (err) {
      throw err;
    }
  }

  async function trashNote(note: BoardNote) {
    const latest = await apiFetch<{ note: BoardNote }>(`/api/board/${note.id}`);
    await apiFetch(`/api/board/${note.id}/trash`, {
      method: "POST",
      headers: versionHeaders(latest.note.version ?? note.version),
      body: JSON.stringify({ actor_id: actingAsId || undefined }),
    });
    navigate({ ...route, recordId: null });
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

  const myGroupIds = useMemo(
    () => (actingAsId ? groups.filter((g) => (g.members ?? []).some((m) => m.id === actingAsId)).map((g) => g.id) : []),
    [groups, actingAsId],
  );

  const chipCounts = useMemo(() => {
    const active = notes.filter((n) => !n.trashedAt);
    return {
      all: active.length,
      assigned: actingAsId ? active.filter((n) => n.assignedToId === actingAsId || n.claimedBy === members.find((m) => m.id === actingAsId)?.handle).length : 0,
      opened: actingAsId ? active.filter((n) => n.callerId === actingAsId).length : 0,
      groups: myGroupIds.length ? active.filter((n) => n.groupId && myGroupIds.includes(n.groupId)).length : 0,
      unassigned: active.filter((n) => !n.assignedToId && !n.claimedBy).length,
      queue: notes.filter(isQueueItem).length,
      overdue: active.filter((n) => isOverdue(n)).length,
      archived: notes.filter((n) => n.trashedAt).length,
    } satisfies Record<WorkView, number>;
  }, [notes, actingAsId, members, myGroupIds]);

  const visibleNotes = useMemo(() => {
    const slice =
      route.workView === "assigned" || route.workView === "opened" || route.workView === "unassigned"
        ? route.workView
        : route.workView === "groups"
          ? "mygroups"
          : "";
    return applyBoardFilters(
      notes,
      {
        ...filters,
        slice,
        includeTrashed: route.workView === "archived",
        overdueOnly: route.workView === "overdue",
      },
      route.workView === "queue",
      actingAsId,
      myGroupIds,
    ).filter((note) => (route.workView === "archived" ? Boolean(note.trashedAt) : true));
  }, [notes, filters, route.workView, actingAsId, myGroupIds]);

  if (!config) {
    return (
      <>
        <UpdateReadyPrompt />
        <div className="login-shell"><p className="muted">{strings.loading}</p></div>
      </>
    );
  }

  if (config.adminLocked) {
    return (
      <>
      <UpdateReadyPrompt />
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
      </>
    );
  }

  if (!firstRunReady && !(config.authRequired && !config.authenticated)) {
    return (
      <>
        <UpdateReadyPrompt />
        <div className="login-shell"><p className="muted">{strings.loading}</p></div>
      </>
    );
  }

  if (config.authRequired && !config.authenticated) {
    return (
      <>
      <UpdateReadyPrompt />
      <div className="login-shell">
        <div className="card login-card">
          <h2>{appTitle} — Sign In</h2>
          <p className="muted">Enter the admin password. Agents use an <code>omcp_</code> API key, not this password.</p>
          {authError && <div className="error-banner">{authError}</div>}
          <form onSubmit={handleLogin}>
            <div className="field">
              <label htmlFor="admin-password">Admin Password</label>
              <input
                id="admin-password"
                type="password"
                inputMode="text"
                enterKeyHint="go"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="w-full">{strings.signIn}</button>
          </form>
        </div>
      </div>
      </>
    );
  }

  if (route.area === "first-run") {
    return (
      <>
      <UpdateReadyPrompt />
      <div className="app-frame first-run-frame">
        {config.insecureOpenAdmin && <InsecureBanner phone={phone} onSetPassword={() => navigate({ ...DEFAULT_ROUTE, area: "settings", settingsSection: "security" })} />}
        <FirstRunScreen
          passwordRequired={!config.authRequired || Boolean(config.insecureOpenAdmin)}
          config={config}
          onPasswordSaved={() => loadConfig()}
          onSkip={() => { void finishFirstRun("skipped").catch(() => undefined); }}
          onDone={() => { void finishFirstRun("done").catch(() => undefined); }}
        />
        {passwordSheet && (
          <Sheet title={strings.setAdminPassword} onClose={() => setPasswordSheet(false)}>
            <label className="field">
              <span>New admin password</span>
              <input id="new-password" type="password" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" />
            </label>
          </Sheet>
        )}
      </div>
      </>
    );
  }

  const workView = route.area === "work";

  return (
    <>
    <UpdateReadyPrompt />
    <div className={`app-frame ${phone ? "phone-frame" : ""}`}>
      {!phone && (
        <DesktopSidebar
          appTitle={appTitle}
          area={route.area}
          collapsed={collapsed}
          spaces={spaces}
          currentSpaceId={currentSpace?.id ?? DEFAULT_SPACE_ID}
          showSwitcher={showSwitcher}
          members={members}
          actingAsId={actingAsId}
          theme={theme}
          authRequired={config.authRequired}
          onSelect={selectArea}
          onNewRecord={() => setShowNew(true)}
          onToggleCollapsed={() => setCollapsed((v) => !v)}
          onSwitchSpace={switchSpace}
          onAddSpace={() => navigate({ ...DEFAULT_ROUTE, area: "settings", settingsSection: "spaces" })}
          onActingAs={setActingAs}
          onTheme={changeTheme}
          onLogout={() => void handleLogout()}
        />
      )}
      <div className="workspace">
        {phone ? (
          <PhoneHeader
            title={titleForRoute(route)}
            live={live}
            spaces={spaces}
            currentSpaceId={currentSpace?.id ?? DEFAULT_SPACE_ID}
            showSwitcher={showSwitcher}
            onOpenSpaces={() => setSpaceSheet(true)}
          />
        ) : (
          <HeaderBar
            appTitle={appTitle}
            title={titleForRoute(route)}
            healthy={healthy && !offline}
            live={live}
          />
        )}
        <main className="workspace-body" id="main-content">
          <a className="skip-link" href="#main-content">{strings.skipToContent}</a>
          {offline && (
            <div className="error-banner" role="status">
              {strings.offlinePage}
              <button type="button" className="secondary sm" onClick={() => void loadWorkspace()}>{strings.retry}</button>
            </div>
          )}
          {config.hostAllowlistPending && (
            <div className="error-banner" role="alert">
              {config.hostAllowlistWarning || "Register the tailnet or Public URL host. Until then this upgrade accepts any Host."}
            </div>
          )}
          {config.insecureOpenAdmin && <InsecureBanner phone={phone} onSetPassword={() => navigate({ ...DEFAULT_ROUTE, area: "settings", settingsSection: "security" })} />}
          {movedNote && (
            <div className="notice-banner">
              {strings.movedToMembers}
              <button
                type="button"
                className="secondary sm"
                onClick={() => {
                  localStorage.setItem(MOVED_NOTE_KEY, "1");
                  setMovedNote(false);
                }}
              >
                {strings.dismiss}
              </button>
            </div>
          )}
          {error && (
            <div className="error-banner">
              {error}
              <button type="button" className="secondary sm" onClick={() => void loadWorkspace()}>{strings.retry}</button>
            </div>
          )}
          {denylistWarning && (
            <div className="error-banner" role="status">
              {denylistWarning}
            </div>
          )}
          {workView && (
            <WorkScreen
              notes={visibleNotes}
              projects={projects}
              groups={groups}
              members={members}
              filters={filters}
              viewMode={viewMode}
              selectedId={route.recordId}
              selectedIds={selectedIds}
              workView={route.workView}
              counts={chipCounts}
              actingAsId={actingAsId}
              myGroupIds={myGroupIds}
              loading={loading}
              phone={phone}
              refreshToken={refreshToken}
              selectMode={selectMode}
              stale={stale}
              manage={route.manage}
              searchInputRef={searchInputRef}
              onWorkView={(view) => navigate({ ...route, area: "work", workView: view, recordId: null, manage: false })}
              onSearch={(value) => setFilters((prev) => ({ ...prev, search: value }))}
              onFilters={setFilters}
              onViewMode={setViewMode}
              onOpen={(id) => {
                const note = notes.find((item) => item.id === id);
                navigate({ ...route, area: "work", recordId: id, spaceSlug: note?.spaceSlug || route.spaceSlug });
              }}
              onSelectedIds={(ids) => {
                setSelectedIds(ids);
                setSelectedVersions((prev) => {
                  const next: Record<string, number> = {};
                  for (const id of ids) next[id] = prev[id] ?? notes.find((note) => note.id === id)?.version ?? 1;
                  return next;
                });
              }}
              onSelectMode={setSelectMode}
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
                setSelectMode(false);
                await loadWorkspace();
                if (conflicts.length > 0) {
                  setError(
                    conflicts
                      .map((item) => `${item.current?.title || item.id} changed while you were editing.`)
                      .join(" "),
                  );
                }
              }}
              onManage={() => navigate({ ...route, area: "work", manage: true })}
              onCloseManage={() => navigate({ ...route, area: "work", manage: false })}
              onReload={() => loadWorkspace().then(() => undefined)}
              onNewRecord={() => setShowNew(true)}
            />
          )}
          {workView && route.recordId && !selected && !loading && (
            <div className="empty-state">
              <p>{strings.recordGone}</p>
              <button type="button" onClick={() => navigate({ ...route, recordId: null })}>{strings.recordGoneBack}</button>
            </div>
          )}
          {route.area === "members" && (
            <MembersScreen
              members={members}
              groups={groups}
              projects={projects}
              notes={notes}
              actorId={actingAsId}
              refreshToken={refreshToken}
              showGroups={route.groups}
              memberId={route.memberId}
              groupId={route.groupId}
              phone={phone}
              loading={loading}
              stale={stale}
              onReload={() => loadWorkspace().then(() => undefined)}
              onOpenMember={(id) => navigate({ ...DEFAULT_ROUTE, area: "members", memberId: id || null, spaceSlug: currentSpace?.slug ?? null })}
              onOpenGroups={() => navigate({ ...DEFAULT_ROUTE, area: "members", groups: true, spaceSlug: currentSpace?.slug ?? null })}
              onOpenGroup={(id) => navigate({ ...DEFAULT_ROUTE, area: "members", groups: true, groupId: id, spaceSlug: currentSpace?.slug ?? null })}
              onOpenBoard={(slice) => {
                setFilters({ ...EMPTY_FILTERS, project: slice.project ?? "", group: slice.group ?? "" });
                selectArea("work");
              }}
              onOpenConnect={(keyId) => navigate({ ...DEFAULT_ROUTE, area: "connect", keyId: keyId ?? null, spaceSlug: currentSpace?.slug ?? null })}
            />
          )}
          {route.area === "connect" && config && (
            <ConnectScreen
              mcpUrl={config.mcpUrl}
              serverName={config.serverName}
              publicUrl={config.publicUrl}
              members={members}
              projects={projects}
              refreshToken={refreshToken}
              highlightKeyId={route.keyId}
              phone={phone}
            />
          )}
          {route.area === "settings" && (
            <SettingsScreen
              config={config}
              members={members}
              spaces={spaces}
              actingAsId={actingAsId}
              theme={theme}
              section={route.settingsSection}
              spaceDetailId={route.spaceId}
              firstRunIncomplete={firstRunIncomplete}
              phone={phone}
              onActingAs={setActingAs}
              onTheme={changeTheme}
              onLogout={() => void handleLogout()}
              onAddSpace={() => navigate({ ...route, area: "settings", settingsSection: "spaces" })}
              onSpacesChanged={loadSpaces}
              onResumeFirstRun={() => {
                void (async () => {
                  firstRunEpoch.current += 1;
                  await apiFetch("/api/first-run", {
                    method: "PATCH",
                    body: JSON.stringify({ status: "in_progress", step: "resume" }),
                  });
                  firstRunIncompleteRef.current = true;
                  setFirstRunIncomplete(true);
                  navigate({ ...DEFAULT_ROUTE, area: "first-run" });
                })();
              }}
              onRestartFirstRun={() => {
                if (!window.confirm(strings.restartConfirm)) return;
                void (async () => {
                  firstRunEpoch.current += 1;
                  await apiFetch("/api/first-run", {
                    method: "PATCH",
                    body: JSON.stringify({ status: "in_progress", step: "restart" }),
                  });
                  firstRunIncompleteRef.current = true;
                  setFirstRunIncomplete(true);
                  navigate({ ...DEFAULT_ROUTE, area: "first-run" });
                })();
              }}
            />
          )}
        </main>
        {phone && workView && (
          <button type="button" className="phone-new-record" onClick={() => setShowNew(true)}>
            {strings.newRecord}
          </button>
        )}
        {phone && (
          <BulkBar
            count={selectedIds.length}
            archived={route.workView === "archived"}
            members={members}
            onBulk={async (action) => {
              const expected_versions = Object.fromEntries(
                selectedIds.map((id) => [id, selectedVersions[id] ?? notes.find((note) => note.id === id)?.version ?? 1]),
              );
              const result = await apiFetch<{
                results: { id: string; status: "updated" | "conflict"; current?: BoardNote }[];
              }>("/api/board/bulk", {
                method: "POST",
                body: JSON.stringify({ ids: selectedIds, expected_versions, ...action, actor_id: actingAsId || undefined }),
              });
              const conflicts = (result.results ?? []).filter((item) => item.status === "conflict");
              setSelectedIds([]);
              setSelectMode(false);
              await loadWorkspace();
              if (conflicts.length > 0) {
                setError(conflicts.map((item) => `${item.current?.title || item.id} changed while you were editing.`).join(" "));
              }
            }}
            onClear={() => {
              setSelectedIds([]);
              setSelectMode(false);
            }}
          />
        )}
        {phone && <BottomTabBar area={route.area} onSelect={selectArea} />}
      </div>

      {selected && !phone && (
        <RecordDrawer
          note={selected}
          notes={notes}
          projects={projects}
          groups={groups}
          members={members}
          actorId={actingAsId}
          onDirtyChange={markRecordDirty}
          onClose={() => navigate({ ...route, recordId: null })}
          onPatch={patchNote}
          onReload={() => loadWorkspace().then(() => undefined)}
          onTrash={trashNote}
          onRestore={restoreNote}
          onOpen={(id) => {
            const note = notes.find((item) => item.id === id);
            navigate({ ...route, recordId: id, spaceSlug: note?.spaceSlug || route.spaceSlug });
          }}
          onFilter={(patch) => {
            setFilters((prev) => ({ ...prev, ...patch, slice: "" }));
            selectArea("work");
          }}
        />
      )}

      {selected && phone && (
        <Sheet
          title={selected.title}
          dirty={recordDirty}
          onClose={() => {
            recordDirtyRef.current = false;
            setRecordDirty(false);
            navigate({ ...route, recordId: null });
          }}
        >
          <RecordDrawer
            note={selected}
            notes={notes}
            projects={projects}
            groups={groups}
            members={members}
            actorId={actingAsId}
            inline
            onDirtyChange={markRecordDirty}
            onClose={() => navigate({ ...route, recordId: null })}
            onPatch={patchNote}
            onReload={() => loadWorkspace().then(() => undefined)}
            onTrash={trashNote}
            onRestore={restoreNote}
            onOpen={(id) => {
            const note = notes.find((item) => item.id === id);
            navigate({ ...route, recordId: id, spaceSlug: note?.spaceSlug || route.spaceSlug });
          }}
            onFilter={(patch) => {
              setFilters((prev) => ({ ...prev, ...patch, slice: "" }));
              selectArea("work");
            }}
          />
        </Sheet>
      )}

      {showNew && (
        <NewRecordModal
          defaultProject={config.defaultProject}
          projects={projects}
          groups={groups}
          members={members}
          actingAsId={actingAsId}
          notes={notes.filter((note) => !note.trashedAt).map((note) => ({ id: note.id, title: note.title }))}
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

      {spaceSheet && (
        <Sheet title="Spaces" onClose={() => setSpaceSheet(false)}>
          <ul className="plain-list">
            {spaces.map((space) => (
              <li key={space.id}>
                <button type="button" className="nav-item" onClick={() => switchSpace(space.id)}>{space.name}</button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => { setSpaceSheet(false); navigate({ ...DEFAULT_ROUTE, area: "settings", settingsSection: "spaces" }); }}>
            {strings.addSpace}
          </button>
        </Sheet>
      )}

      {passwordSheet && (
        <Sheet title={strings.setAdminPassword} onClose={() => setPasswordSheet(false)}>
          <p>Set a password to turn open admin off. This phone stays signed in.</p>
          <label className="field">
            <span>New admin password</span>
            <input id="new-password" type="password" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" />
          </label>
          <label className="field">
            <span>Confirm admin password</span>
            <input id="confirm-password" type="password" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" />
          </label>
          <button type="button" onClick={() => { setPasswordSheet(false); navigate({ ...DEFAULT_ROUTE, area: "settings", settingsSection: "security" }); }}>
            Continue
          </button>
        </Sheet>
      )}
    </div>
    </>
  );
}
