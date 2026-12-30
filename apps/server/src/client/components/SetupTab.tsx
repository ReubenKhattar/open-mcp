import { useEffect, useState } from "react";
import { apiFetch, deriveHandle, ROUTING_EVENTS, versionHeaders, type ApiKeyRecord, type AppConfig, type DirectoryMember, type MemberKind } from "../api";
import { BackupsPanel } from "./BackupsPanel";

type ClientKind = "generic" | "cursor" | "claude";

export function SetupTab({
  config,
  members,
  onReload,
  onGoToBoard,
  onGoToDirectory,
  onGoToKeys,
}: {
  config: AppConfig;
  members: DirectoryMember[];
  onReload: () => Promise<void>;
  onGoToBoard: () => void;
  onGoToDirectory: () => void;
  onGoToKeys: () => void;
}) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [ownerName, setOwnerName] = useState("Owner");
  const [botName, setBotName] = useState("");
  const [botHandle, setBotHandle] = useState("");
  const [botHandleTouched, setBotHandleTouched] = useState(false);
  const [botKind, setBotKind] = useState<MemberKind>("bot");
  const [botRole, setBotRole] = useState("");
  const [botWebhook, setBotWebhook] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [keyLabel, setKeyLabel] = useState("");
  const [createdToken, setCreatedToken] = useState("");
  const [clientKind, setClientKind] = useState<ClientKind>("generic");
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [skippedBot, setSkippedBot] = useState(false);

  async function loadStatus() {
    try {
      const kRes = await apiFetch<{ keys: ApiKeyRecord[] }>("/api/keys");
      setKeys(kRes.keys.filter((k) => k.status === "active"));
    } catch {
      // Ignore initial load issues
    }
  }

  useEffect(() => {
    void loadStatus();
  }, []);

  async function handleOwner(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/directory/owner", {
        method: "POST",
        body: JSON.stringify({ name: ownerName, handle: deriveHandle(ownerName), role: "Owner" }),
      });
      setNotice(`Directory owner "${ownerName}" is ready.`);
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to seed owner");
    }
  }

  async function handleBot(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      const handle = botHandle || deriveHandle(botName);
      const existing = members.find((member) => member.handle === handle);
      await apiFetch("/api/directory", {
        method: "POST",
        headers: versionHeaders(existing?.version),
        body: JSON.stringify({
          name: botName,
          handle,
          kind: botKind,
          role: botRole,
          webhookUrl: botWebhook,
          webhookSecret: botSecret || undefined,
          webhookEvents: [...ROUTING_EVENTS],
          upsert: true,
        }),
      });
      setNotice(`Onboarded ${botName}. They are immediately selectable as Caller, Assigned To, and Watch List.`);
      setBotName("");
      setBotHandle("");
      setBotHandleTouched(false);
      setBotRole("");
      setBotWebhook("");
      setBotSecret("");
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to onboard member");
    }
  }

  async function handleQuickKey(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      const res = await apiFetch<{ key: ApiKeyRecord; token: string }>("/api/keys", {
        method: "POST",
        body: JSON.stringify({
          label: keyLabel,
          note: "Created during setup",
          memberId: members.find((m) => m.handle === keyLabel.trim().toLowerCase() || m.name.toLowerCase() === keyLabel.trim().toLowerCase())?.id,
        }),
      });
      setCreatedToken(res.token);
      setKeyLabel("");
      setNotice(`Generated API key for "${res.key.label}". It is pre-filled in Step 5 below.`);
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
    generic: JSON.stringify({ mcpServers: { [config.serverName]: { url: config.mcpUrl, headers: { Authorization: `Bearer ${displayToken}` } } } }, null, 2),
    cursor: JSON.stringify({ mcpServers: { [config.serverName]: { url: config.mcpUrl, headers: { Authorization: `Bearer ${displayToken}` } } } }, null, 2),
    claude: JSON.stringify({
      mcpServers: {
        [config.serverName]: {
          command: "npx",
          args: ["-y", "mcp-remote", config.mcpUrl, "--header", `Authorization: Bearer ${displayToken}`],
        },
      },
    }, null, 2),
  };

  const hasOwner = members.some((m) => m.kind === "user");
  const hasBot = members.some((m) => m.kind === "bot") || skippedBot;
  const hasKeys = keys.length > 0;
  const completedSteps = 1 + (hasOwner ? 1 : 0) + (hasBot ? 1 : 0) + (hasKeys ? 1 : 0);

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Setup</h2>
          <p>Seed the owner, onboard bots with webhooks, mint a key, and connect an MCP client. Assignment Groups are optional.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="card">
        <div className="row space-between">
          <div>
            <h2>Welcome to {config.serverName} · {config.appName}</h2>
            <p className="muted" style={{ margin: "0 0 0.75rem", maxWidth: 720 }}>
              This workspace uses a Directory of users and bots. Records default to Caller, Assigned To, and Watch List. When work is assigned or updated, the matching member webhook fires automatically. Label subscriptions and changed-since polling cover local runtimes that are offline for stretches. Assignment Groups remain optional for shared queues.
            </p>
            <div className="row">
              <span className="pill ok"><span className="status-dot" /> Server online</span>
              <span className="pill accent">{config.toolCount} MCP tools ready</span>
              <span className="pill">Storage: {config.driver === "pglite" ? "Embedded PGlite (local)" : "PostgreSQL"}</span>
              <span className="pill">{completedSteps} / 4 setup items ready</span>
            </div>
          </div>
          <div className="row">
            <button type="button" onClick={onGoToBoard}>Open Board</button>
            <button type="button" className="secondary" onClick={onGoToDirectory}>Open Directory</button>
            <button type="button" className="secondary" onClick={onGoToKeys}>Manage Keys</button>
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
              Supports Streamable HTTP JSON-RPC, Bearer API keys, and OAuth 2.1 + PKCE discovery. Agents authenticate to <code>/mcp</code> with an <code>omcp_</code> API key. The admin password unlocks this Web UI only.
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
            <span className={`step-badge ${hasOwner ? "done" : ""}`}>{hasOwner ? "✓" : "2"}</span>
            <div className="step-content">
              <div className="row space-between">
                <h3>2. Confirm the Directory Owner</h3>
                {hasOwner && <span className="pill ok">{members.filter((m) => m.kind === "user").length} users</span>}
              </div>
              <p className="muted" style={{ marginTop: 0 }}>
                First-run setup seeds a human owner. Confirm or rename that owner here so Acting as, Caller, and Opened by Me have a real person.
              </p>
              <form onSubmit={handleOwner}>
                <div className="field">
                  <label>Owner name</label>
                  <input value={ownerName} onChange={(e) => setOwnerName(e.target.value)} required />
                </div>
                <button type="submit">{hasOwner ? "Update Owner" : "Create Owner"}</button>
              </form>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="step-card">
            <span className={`step-badge ${hasBot ? "done" : ""}`}>{hasBot ? "✓" : "3"}</span>
            <div className="step-content">
              <div className="row space-between">
                <h3>3. Onboard a Bot</h3>
                {members.some((m) => m.kind === "bot") && <span className="pill ok">{members.filter((m) => m.kind === "bot").length} bots</span>}
              </div>
              <p className="muted" style={{ marginTop: 0 }}>
                One form captures name, handle, role, webhook URL, and Bearer secret. After onboarding, add an HMAC signing secret and label subscriptions such as <code>for:local-agent</code> in Directory. A global firehose can filter with includes such as <code>for:alfred</code> or excludes such as <code>-watchdog</code>. LAN HTTP stays off until you enable it in Directory settings. That setting only governs plain HTTP; HTTPS to private or loopback addresses is allowed. Already-stored LAN HTTP targets remain grandfathered until you revoke them.
              </p>
              <form onSubmit={handleBot}>
                <div className="field">
                  <label>Name</label>
                  <input
                    value={botName}
                    onChange={(e) => {
                      const name = e.target.value;
                      setBotName(name);
                      if (!botHandleTouched) setBotHandle(deriveHandle(name));
                    }}
                    placeholder="e.g. Alfred"
                    required
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Handle</label>
                    <input value={botHandle} onChange={(e) => { setBotHandle(e.target.value); setBotHandleTouched(true); }} />
                  </div>
                  <div className="field">
                    <label>Kind</label>
                    <select value={botKind} onChange={(e) => setBotKind(e.target.value as MemberKind)}>
                      <option value="bot">Bot</option>
                      <option value="user">User</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label>Role</label>
                  <input value={botRole} onChange={(e) => setBotRole(e.target.value)} placeholder="Chief of Staff" />
                </div>
                <div className="field">
                  <label>Webhook URL</label>
                  <input value={botWebhook} onChange={(e) => setBotWebhook(e.target.value)} placeholder="https://example.com/hooks/agent" />
                </div>
                <div className="field">
                  <label>Bearer secret</label>
                  <input type="password" value={botSecret} onChange={(e) => setBotSecret(e.target.value)} />
                </div>
                <div className="row">
                  <button type="submit">Onboard member</button>
                  <button type="button" className="secondary" onClick={() => setSkippedBot(true)}>Skip for now</button>
                </div>
              </form>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="step-card">
          <span className={`step-badge ${hasKeys ? "done" : ""}`}>{hasKeys ? "✓" : "4"}</span>
          <div className="step-content">
            <div className="row space-between">
              <h3>4. Generate an API Key</h3>
              {hasKeys && <span className="pill ok">{keys.length} active</span>}
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Create one labeled <code>omcp_</code> key per bot or editor. Bind the key to a Directory member (or match the label to a handle) so MCP mutations attribute <code>actor_id</code> and webhook loop guards work automatically.
            </p>
            <form onSubmit={handleQuickKey}>
              <div className="field">
                <label>Client / Agent Label</label>
                <input value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} placeholder="e.g. alfred or cursor-local" required />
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

      <div className="card">
        <div className="step-card">
          <span className="step-badge">5</span>
          <div className="step-content">
            <div className="row space-between" style={{ marginBottom: "0.4rem" }}>
              <h3 style={{ margin: 0 }}>5. Connect Your MCP Client</h3>
              <button type="button" className="secondary sm" onClick={() => copy(snippets[clientKind], "snippet")}>
                {copied === "snippet" ? "Copied!" : "Copy JSON"}
              </button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Paste this config into your MCP client. After connecting, call <code>list_directory</code>, then <code>leave_handoff</code> with <code>assigned_to</code>. Assignment Groups are optional.
            </p>
            <div className="sub-tabs">
              <button type="button" className={`sub-tab ${clientKind === "generic" ? "active" : ""}`} onClick={() => setClientKind("generic")}>HTTP MCP</button>
              <button type="button" className={`sub-tab ${clientKind === "cursor" ? "active" : ""}`} onClick={() => setClientKind("cursor")}>Cursor</button>
              <button type="button" className={`sub-tab ${clientKind === "claude" ? "active" : ""}`} onClick={() => setClientKind("claude")}>Claude Desktop</button>
            </div>
            <pre className="code-block"><code>{snippets[clientKind]}</code></pre>
          </div>
        </div>
      </div>

      <BackupsPanel />
    </div>
  );
}
