import { useEffect, useState } from "react";
import { apiFetch, type ApiKeyRecord, type AppConfig, type AssignmentGroup } from "../api";

type ClientKind = "generic" | "cursor" | "claude";

export function SetupTab({
  config,
  onGoToBoard,
  onGoToKeys,
}: {
  config: AppConfig;
  onGoToBoard: () => void;
  onGoToKeys: () => void;
}) {
  const [groups, setGroups] = useState<AssignmentGroup[]>([]);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [groupName, setGroupName] = useState("");
  const [groupDesc, setGroupDesc] = useState("");
  const [keyLabel, setKeyLabel] = useState("");
  const [createdToken, setCreatedToken] = useState("");
  const [clientKind, setClientKind] = useState<ClientKind>("generic");
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadStatus() {
    try {
      const [gRes, kRes] = await Promise.all([
        apiFetch<{ groups: AssignmentGroup[] }>("/api/groups"),
        apiFetch<{ keys: ApiKeyRecord[] }>("/api/keys"),
      ]);
      setGroups(gRes.groups);
      setKeys(kRes.keys.filter((k) => k.status === "active"));
    } catch {
      // Ignore initial load issues
    }
  }

  useEffect(() => {
    void loadStatus();
  }, []);

  async function handleQuickGroup(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/groups", {
        method: "POST",
        body: JSON.stringify({ name: groupName, description: groupDesc }),
      });
      setNotice(`Created assignment group "${groupName}".`);
      setGroupName("");
      setGroupDesc("");
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create group");
    }
  }

  async function handleQuickKey(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      const res = await apiFetch<{ key: ApiKeyRecord; token: string }>("/api/keys", {
        method: "POST",
        body: JSON.stringify({ label: keyLabel, note: "Created during setup" }),
      });
      setCreatedToken(res.token);
      setKeyLabel("");
      setNotice(`Generated API key for "${res.key.label}". It is pre-filled in Step 4 below.`);
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create key");
    }
  }

  function copy(text: string, id: string) {
    void navigator.clipboard.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(""), 1800);
  }

  const displayToken = createdToken || "omcp_YOUR_API_KEY";

  const snippets: Record<ClientKind, string> = {
    generic: JSON.stringify(
      {
        mcpServers: {
          [config.serverName]: {
            url: config.mcpUrl,
            headers: { Authorization: `Bearer ${displayToken}` },
          },
        },
      },
      null,
      2,
    ),
    cursor: JSON.stringify(
      {
        mcpServers: {
          [config.serverName]: {
            url: config.mcpUrl,
            headers: { Authorization: `Bearer ${displayToken}` },
          },
        },
      },
      null,
      2,
    ),
    claude: JSON.stringify(
      {
        mcpServers: {
          [config.serverName]: {
            command: "npx",
            args: ["-y", "mcp-remote", config.mcpUrl, "--header", `Authorization: Bearer ${displayToken}`],
          },
        },
      },
      null,
      2,
    ),
  };

  const hasGroups = groups.length > 0;
  const hasKeys = keys.length > 0;
  const completedSteps = 1 + (hasGroups ? 1 : 0) + (hasKeys ? 1 : 0);

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Setup</h2>
          <p>Create a queue, mint a key, and connect an MCP client.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="card">
        <div className="row space-between">
          <div>
            <h2>Welcome to {config.serverName} · {config.appName}</h2>
            <p className="muted" style={{ margin: "0 0 0.75rem", maxWidth: 680 }}>
              Your standalone MCP server for {config.appName} (shared notes, tickets, and handoffs) is running. Follow the quick steps below to create a queue, mint an API key, and connect any MCP client.
            </p>
            <div className="row">
              <span className="pill ok">
                <span className="status-dot" /> Server online
              </span>
              <span className="pill accent">{config.toolCount} MCP tools ready</span>
              <span className="pill">Storage: {config.driver === "pglite" ? "Embedded PGlite (local)" : "PostgreSQL"}</span>
              <span className="pill">{completedSteps} / 3 setup items ready</span>
            </div>
          </div>
          <div className="row">
            <button type="button" onClick={onGoToBoard}>
              Open Board
            </button>
            <button type="button" className="secondary" onClick={onGoToKeys}>
              Manage Keys
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="step-card">
          <span className="step-badge done">✓</span>
          <div className="step-content">
            <div className="row space-between">
              <h3>1. Verify Your MCP Endpoint</h3>
              <span className="pill ok">Ready</span>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Supports Streamable HTTP JSON-RPC (<code>2025-03-26</code> &amp; <code>2024-11-05</code>), optional SSE, Bearer API keys, and OAuth 2.1 + PKCE discovery.
            </p>
            <div className="row">
              <code style={{ padding: "0.45rem 0.7rem", wordBreak: "break-all" }}>{config.mcpUrl}</code>
              <button type="button" className="secondary sm" onClick={() => copy(config.mcpUrl, "url")}>
                {copied === "url" ? "Copied!" : "Copy URL"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="step-card">
            <span className={`step-badge ${hasGroups ? "done" : ""}`}>{hasGroups ? "✓" : "2"}</span>
            <div className="step-content">
              <div className="row space-between">
                <h3>2. Create an Assignment Group</h3>
                {hasGroups && <span className="pill ok">{groups.length} active</span>}
              </div>
              <p className="muted" style={{ marginTop: 0 }}>
                Assignment groups are named queues for your agents or teammates (e.g. <strong>Engineering</strong>, <strong>Design</strong>, <strong>QA</strong>).
              </p>
              <form onSubmit={handleQuickGroup}>
                <div className="field">
                  <label>Group Name</label>
                  <input
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="e.g. Engineering"
                    required
                  />
                </div>
                <div className="field">
                  <label>Description (optional)</label>
                  <input
                    value={groupDesc}
                    onChange={(e) => setGroupDesc(e.target.value)}
                    placeholder="Handles backend & API tasks"
                  />
                </div>
                <button type="submit">Create Group</button>
              </form>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="step-card">
            <span className={`step-badge ${hasKeys ? "done" : ""}`}>{hasKeys ? "✓" : "3"}</span>
            <div className="step-content">
              <div className="row space-between">
                <h3>3. Generate an API Key</h3>
                {hasKeys && <span className="pill ok">{keys.length} active</span>}
              </div>
              <p className="muted" style={{ marginTop: 0 }}>
                Create one labeled <code>omcp_</code> key per bot or editor. Its label automatically stamps <code>source</code> and <code>claimed_by</code>.
              </p>
              <form onSubmit={handleQuickKey}>
                <div className="field">
                  <label>Client / Agent Label</label>
                  <input
                    value={keyLabel}
                    onChange={(e) => setKeyLabel(e.target.value)}
                    placeholder="e.g. cursor-local or build-agent"
                    required
                  />
                </div>
                <button type="submit">Generate omcp_ Key</button>
              </form>

              {createdToken && (
                <div className="success-banner" style={{ marginTop: "0.85rem", marginBottom: 0 }}>
                  <strong>Copy this key now (shown once):</strong>
                  <pre className="code-block">{createdToken}</pre>
                  <button type="button" className="secondary sm" onClick={() => copy(createdToken, "token")}>
                    {copied === "token" ? "Copied!" : "Copy Key"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="step-card">
          <span className="step-badge">4</span>
          <div className="step-content">
            <div className="row space-between" style={{ marginBottom: "0.4rem" }}>
              <h3 style={{ margin: 0 }}>4. Connect Your MCP Client</h3>
              <button type="button" className="secondary sm" onClick={() => copy(snippets[clientKind], "snippet")}>
                {copied === "snippet" ? "Copied!" : "Copy JSON"}
              </button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Paste this config into your MCP client. {createdToken ? "Your new key is already filled in." : "Replace omcp_YOUR_API_KEY with your generated key."}
            </p>
            <div className="sub-tabs">
              <button
                type="button"
                className={`sub-tab ${clientKind === "generic" ? "active" : ""}`}
                onClick={() => setClientKind("generic")}
              >
                HTTP MCP
              </button>
              <button
                type="button"
                className={`sub-tab ${clientKind === "cursor" ? "active" : ""}`}
                onClick={() => setClientKind("cursor")}
              >
                Cursor
              </button>
              <button
                type="button"
                className={`sub-tab ${clientKind === "claude" ? "active" : ""}`}
                onClick={() => setClientKind("claude")}
              >
                Claude Desktop
              </button>
            </div>
            <pre className="code-block">
              <code>{snippets[clientKind]}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
