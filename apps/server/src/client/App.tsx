import { useEffect, useState } from "react";
import { apiFetch, type AppConfig } from "./api";
import { BoardTab } from "./components/BoardTab";
import { GroupsProjectsTab } from "./components/GroupsProjectsTab";
import { KeysConnectTab } from "./components/KeysConnectTab";
import { SetupTab } from "./components/SetupTab";
import { WebhooksTab } from "./components/WebhooksTab";

type TabId = "setup" | "board" | "groups" | "keys" | "webhooks";

const VALID_TABS: TabId[] = ["setup", "board", "groups", "keys", "webhooks"];

function tabFromHash(): TabId {
  const hash = window.location.hash.replace(/^#/, "").toLowerCase() as TabId;
  return VALID_TABS.includes(hash) ? hash : "setup";
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  function selectTab(next: TabId) {
    setTab(next);
    if (window.location.hash !== `#${next}`) {
      window.history.replaceState(null, "", `#${next}`);
    }
  }

  async function loadConfig() {
    const data = await apiFetch<AppConfig>("/api/config");
    setConfig(data);
    document.title = `${data.serverName} · ${data.appName}`;
  }

  useEffect(() => {
    void loadConfig();
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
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

  if (!config) {
    return (
      <div className="app-shell">
        <p className="muted">Loading open-mcp...</p>
      </div>
    );
  }

  if (config.authRequired && !config.authenticated) {
    return (
      <div className="app-shell" style={{ maxWidth: 420, marginTop: "4rem" }}>
        <div className="card">
          <h2>{config.serverName} · {config.appName} — Sign In</h2>
          <p className="muted">Admin protection is enabled for this deployment.</p>
          {authError && <div className="error-banner">{authError}</div>}
          <form onSubmit={handleLogin}>
            <div className="field">
              <label>Admin Password / Token</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <button type="submit" style={{ width: "100%" }}>
              Sign In
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">M</div>
          <div className="brand-text">
            <h1>{config.serverName} · {config.appName}</h1>
            <div className="brand-sub">Shared Notes, Tickets &amp; Handoffs</div>
          </div>
        </div>
        <div className="topbar-meta">
          <span className="pill ok">
            <span className="status-dot" /> {config.toolCount} tools
          </span>
          <span className="pill">db: {config.driver}</span>
          <div className="endpoint-chip">
            <code title={config.mcpUrl}>{config.mcpUrl}</code>
            <button
              type="button"
              className="secondary sm"
              onClick={() => {
                void navigator.clipboard.writeText(config.mcpUrl);
                setCopiedUrl(true);
                setTimeout(() => setCopiedUrl(false), 1500);
              }}
            >
              {copiedUrl ? "Copied" : "Copy"}
            </button>
          </div>
          {config.authRequired && (
            <button type="button" className="secondary sm" onClick={handleLogout}>
              Sign Out
            </button>
          )}
        </div>
      </header>

      <nav className="tabs-bar" aria-label="Primary navigation">
        <button type="button" className={`tab-btn ${tab === "setup" ? "active" : ""}`} onClick={() => selectTab("setup")}>
          Setup
        </button>
        <button type="button" className={`tab-btn ${tab === "board" ? "active" : ""}`} onClick={() => selectTab("board")}>
          Board
        </button>
        <button type="button" className={`tab-btn ${tab === "groups" ? "active" : ""}`} onClick={() => selectTab("groups")}>
          Groups &amp; Projects
        </button>
        <button type="button" className={`tab-btn ${tab === "keys" ? "active" : ""}`} onClick={() => selectTab("keys")}>
          API Keys &amp; Connect
        </button>
        <button type="button" className={`tab-btn ${tab === "webhooks" ? "active" : ""}`} onClick={() => selectTab("webhooks")}>
          Webhooks
        </button>
      </nav>

      {tab === "setup" && (
        <SetupTab
          config={config}
          onGoToBoard={() => selectTab("board")}
          onGoToKeys={() => selectTab("keys")}
        />
      )}
      {tab === "board" && <BoardTab defaultProject={config.defaultProject} />}
      {tab === "groups" && <GroupsProjectsTab />}
      {tab === "keys" && <KeysConnectTab mcpUrl={config.mcpUrl} serverName={config.serverName} />}
      {tab === "webhooks" && <WebhooksTab />}
    </div>
  );
}
