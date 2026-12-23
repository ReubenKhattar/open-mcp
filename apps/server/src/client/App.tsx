import { useEffect, useState } from "react";
import { apiFetch, type AppConfig } from "./api";
import { BoardTab } from "./components/BoardTab";
import { GroupsProjectsTab } from "./components/GroupsProjectsTab";
import { KeysConnectTab } from "./components/KeysConnectTab";
import { WebhooksTab } from "./components/WebhooksTab";

type TabId = "board" | "groups" | "keys" | "webhooks";

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [tab, setTab] = useState<TabId>("board");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");

  async function loadConfig() {
    const data = await apiFetch<AppConfig>("/api/config");
    setConfig(data);
  }

  useEffect(() => {
    void loadConfig();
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
          <h2>{config.serverName} — Sign In</h2>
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
            <button type="submit">Sign In</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>{config.serverName}</h1>
          <span className="pill ok">{config.toolCount} MCP tools</span>
          <span className="pill">db: {config.driver}</span>
        </div>
        <div className="row">
          <span className="muted">
            MCP: <code>{config.mcpUrl}</code>
          </span>
          {config.authRequired && (
            <button type="button" className="secondary" onClick={handleLogout}>
              Sign Out
            </button>
          )}
        </div>
      </header>

      <nav className="tabs">
        <button type="button" className={`tab-btn ${tab === "board" ? "active" : ""}`} onClick={() => setTab("board")}>
          Board
        </button>
        <button type="button" className={`tab-btn ${tab === "groups" ? "active" : ""}`} onClick={() => setTab("groups")}>
          Groups &amp; Projects
        </button>
        <button type="button" className={`tab-btn ${tab === "keys" ? "active" : ""}`} onClick={() => setTab("keys")}>
          API Keys &amp; Connect
        </button>
        <button type="button" className={`tab-btn ${tab === "webhooks" ? "active" : ""}`} onClick={() => setTab("webhooks")}>
          Webhooks
        </button>
      </nav>

      {tab === "board" && <BoardTab defaultProject={config.defaultProject} />}
      {tab === "groups" && <GroupsProjectsTab />}
      {tab === "keys" && <KeysConnectTab mcpUrl={config.mcpUrl} serverName={config.serverName} />}
      {tab === "webhooks" && <WebhooksTab />}
    </div>
  );
}
