import { useEffect, useState } from "react";
import { apiFetch, type ApiKeyRecord, type KeyAuditEvent } from "../api";

type ClientKind = "generic" | "cursor" | "claude";

export function KeysConnectTab({ mcpUrl, serverName }: { mcpUrl: string; serverName: string }) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [events, setEvents] = useState<KeyAuditEvent[]>([]);
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [newToken, setNewToken] = useState("");
  const [clientKind, setClientKind] = useState<ClientKind>("generic");
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setError("");
    try {
      const data = await apiFetch<{ keys: ApiKeyRecord[]; events: KeyAuditEvent[] }>("/api/keys");
      setKeys(data.keys);
      setEvents(data.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load keys");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await apiFetch<{ key: ApiKeyRecord; token: string }>("/api/keys", {
        method: "POST",
        body: JSON.stringify({ label, note }),
      });
      setNewToken(res.token);
      setLabel("");
      setNote("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create key");
    }
  }

  async function handleRevoke(id: string) {
    setError("");
    try {
      await apiFetch(`/api/keys/${id}/revoke`, { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke key");
    }
  }

  function copy(text: string, id: string) {
    void navigator.clipboard.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(""), 1800);
  }

  const displayToken = newToken || "omcp_YOUR_API_KEY";

  const snippets: Record<ClientKind, string> = {
    generic: JSON.stringify(
      {
        mcpServers: {
          [serverName]: {
            url: mcpUrl,
            headers: {
              Authorization: `Bearer ${displayToken}`,
            },
          },
        },
      },
      null,
      2,
    ),
    cursor: JSON.stringify(
      {
        mcpServers: {
          [serverName]: {
            url: mcpUrl,
            headers: {
              Authorization: `Bearer ${displayToken}`,
            },
          },
        },
      },
      null,
      2,
    ),
    claude: JSON.stringify(
      {
        mcpServers: {
          [serverName]: {
            command: "npx",
            args: [
              "-y",
              "mcp-remote",
              mcpUrl,
              "--header",
              `Authorization: Bearer ${displayToken}`,
            ],
          },
        },
      },
      null,
      2,
    ),
  };

  return (
    <div>
      {error && <div className="error-banner">{error}</div>}

      <div className="grid-2">
        <div className="card">
          <h2>Create API Key</h2>
          <p className="muted">
            Create one labeled <code>omcp_</code> key per agent or client. The key label is automatically stamped as <code>source</code> and <code>claimed_by</code> on tool calls.
          </p>
          <form onSubmit={handleCreate}>
            <div className="field">
              <label>Key Label (agent or client name)</label>
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. build-bot, cursor-local" required />
            </div>
            <div className="field">
              <label>Note (optional)</label>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Where this key is used" />
            </div>
            <button type="submit">Generate omcp_ Key</button>
          </form>

          {newToken && (
            <div className="success-banner" style={{ marginTop: "1rem", marginBottom: 0 }}>
              <strong>Copy your new API key now — it will not be shown again:</strong>
              <pre className="code-block">{newToken}</pre>
              <button type="button" className="secondary sm" onClick={() => copy(newToken, "token")}>
                {copied === "token" ? "Copied!" : "Copy Key"}
              </button>
            </div>
          )}
        </div>

        <div className="card">
          <div className="row space-between" style={{ marginBottom: "0.4rem" }}>
            <h2 style={{ margin: 0 }}>Connect an MCP Client</h2>
            <button type="button" className="secondary sm" onClick={() => copy(snippets[clientKind], "snippet")}>
              {copied === "snippet" ? "Copied!" : "Copy JSON"}
            </button>
          </div>
          <p className="muted">
            Endpoint: <code style={{ wordBreak: "break-all" }}>{mcpUrl}</code> · Supports Bearer API keys and OAuth 2.1 + PKCE.
          </p>
          <div className="sub-tabs">
            <button
              type="button"
              className={`sub-tab ${clientKind === "generic" ? "active" : ""}`}
              onClick={() => setClientKind("generic")}
            >
              Grok Bot / HTTP MCP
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

      <div className="card">
        <h2>API Keys</h2>
        {keys.length === 0 ? (
          <p className="muted">No API keys created yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Prefix</th>
                  <th>Status</th>
                  <th>Last Used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td>
                      <strong>{k.label}</strong>
                      {k.note && <div className="muted">{k.note}</div>}
                    </td>
                    <td><code>{k.tokenPrefix}…</code></td>
                    <td>
                      <span className={`pill ${k.status === "active" ? "ok" : "danger"}`}>{k.status}</span>
                    </td>
                    <td className="muted">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "Never"}</td>
                    <td>
                      {k.status === "active" && (
                        <button type="button" className="danger sm" onClick={() => handleRevoke(k.id)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Recent Key Audit Events</h2>
        {events.length === 0 ? (
          <p className="muted">No audit events recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Key</th>
                  <th>Kind</th>
                  <th>Tool</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="muted">{new Date(ev.at).toLocaleString()}</td>
                    <td>{ev.keyLabel || ev.keyId.slice(0, 8)}</td>
                    <td>{ev.kind}</td>
                    <td><code>{ev.tool || "—"}</code></td>
                    <td>
                      {ev.ok === null ? "—" : ev.ok ? <span className="pill ok">ok</span> : <span className="pill danger">error</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
