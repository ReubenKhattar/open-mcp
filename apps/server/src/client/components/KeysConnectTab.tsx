import { useEffect, useState } from "react";
import { Copy, KeyRound, ShieldOff, Trash2 } from "lucide-react";
import { apiFetch, type ApiKeyRecord, type DirectoryMember, type KeyAuditEvent } from "../api";

type ClientKind = "generic" | "cursor" | "claude";

export function KeysConnectTab({ mcpUrl, serverName, members, refreshToken = 0 }: { mcpUrl: string; serverName: string; members: DirectoryMember[]; refreshToken?: number }) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [events, setEvents] = useState<KeyAuditEvent[]>([]);
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [memberId, setMemberId] = useState("");
  const [access, setAccess] = useState<"read" | "write">("write");
  const [projectIds, setProjectIds] = useState("");
  const [labelNames, setLabelNames] = useState("");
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
  }, [refreshToken]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await apiFetch<{ key: ApiKeyRecord; token: string }>("/api/keys", {
        method: "POST",
        body: JSON.stringify({
          label,
          note,
          memberId: memberId || undefined,
          access,
          projectIds: projectIds.split(",").map((item) => item.trim()).filter(Boolean),
          labelNames: labelNames.split(",").map((item) => item.trim()).filter(Boolean),
        }),
      });
      setNewToken(res.token);
      setLabel("");
      setNote("");
      setMemberId("");
      setAccess("write");
      setProjectIds("");
      setLabelNames("");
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

  async function handleDelete(id: string, label: string) {
    const confirmed = window.confirm(
      `Delete revoked key ${label}? The audit history keeps the label and prefix. The key cannot be restored.`,
    );
    if (!confirmed) return;
    setError("");
    try {
      await apiFetch(`/api/keys/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete key");
    }
  }

  function copy(text: string, id: string) {
    void navigator.clipboard.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(""), 1800);
  }

  const displayToken = newToken || "omcp_YOUR_API_KEY";
  const snippets: Record<ClientKind, string> = {
    generic: JSON.stringify({ mcpServers: { [serverName]: { url: mcpUrl, headers: { Authorization: `Bearer ${displayToken}` } } } }, null, 2),
    cursor: JSON.stringify({ mcpServers: { [serverName]: { url: mcpUrl, headers: { Authorization: `Bearer ${displayToken}` } } } }, null, 2),
    claude: JSON.stringify({
      mcpServers: {
        [serverName]: {
          command: "npx",
          args: ["-y", "mcp-remote", mcpUrl, "--header", `Authorization: Bearer ${displayToken}`],
        },
      },
    }, null, 2),
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>API Keys & Connect</h2>
          <p>Mint labeled keys and copy a ready-to-paste MCP client snippet.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}

      <div className="grid-2">
        <div className="card">
          <h2><KeyRound size={16} /> Create API Key</h2>
          <form onSubmit={handleCreate}>
            <div className="field">
              <label htmlFor="key-label">Key Label</label>
              <input id="key-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. build-agent" required />
            </div>
            <div className="field">
              <label>Note</label>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Where this key is used" />
            </div>
            <div className="field">
              <label htmlFor="key-member">Directory member (optional)</label>
              <select id="key-member" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
                <option value="">Unbound — actor falls back to key label</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>{m.name} (@{m.handle})</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="key-access">Access</label>
              <select id="key-access" value={access} onChange={(e) => setAccess(e.target.value === "read" ? "read" : "write")}>
                <option value="write">Read-write</option>
                <option value="read">Read-only</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="key-projects">Project ids (optional, comma-separated)</label>
              <input id="key-projects" value={projectIds} onChange={(e) => setProjectIds(e.target.value)} placeholder="Leave empty for every project" />
            </div>
            <div className="field">
              <label htmlFor="key-labels">Label names (optional, comma-separated)</label>
              <input id="key-labels" value={labelNames} onChange={(e) => setLabelNames(e.target.value)} placeholder="Leave empty for every label" />
            </div>
            <button type="submit">Generate Key</button>
          </form>
          {newToken && (
            <div className="success-banner" style={{ marginTop: 12 }}>
              <strong>Copy this key now — it will not be shown again.</strong>
              <pre className="code-block">{newToken}</pre>
              <button type="button" className="secondary sm" onClick={() => copy(newToken, "token")}>
                <Copy size={12} /> {copied === "token" ? "Copied" : "Copy Key"}
              </button>
            </div>
          )}
        </div>
        <div className="card">
          <div className="row space-between">
            <h2>Connect an MCP Client</h2>
            <button type="button" className="secondary sm" onClick={() => copy(snippets[clientKind], "snippet")}>
              <Copy size={12} /> {copied === "snippet" ? "Copied" : "Copy JSON"}
            </button>
          </div>
          <p className="muted">Endpoint: <code>{mcpUrl}</code>. Agents use an <code>omcp_</code> API key here. The admin password is only for this Web UI.</p>
          <div className="sub-tabs">
            <button type="button" className={`sub-tab ${clientKind === "generic" ? "active" : ""}`} onClick={() => setClientKind("generic")}>HTTP MCP</button>
            <button type="button" className={`sub-tab ${clientKind === "cursor" ? "active" : ""}`} onClick={() => setClientKind("cursor")}>Cursor</button>
            <button type="button" className={`sub-tab ${clientKind === "claude" ? "active" : ""}`} onClick={() => setClientKind("claude")}>Claude Desktop</button>
          </div>
          <pre className="code-block"><code>{snippets[clientKind]}</code></pre>
        </div>
      </div>

      <div className="table-panel" style={{ marginBottom: 12 }}>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Label</th>
                <th>Prefix</th>
                <th>Member</th>
                <th>Access</th>
                <th>Status</th>
                <th>Last Used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr><td colSpan={7} className="muted">No API keys created yet.</td></tr>
              ) : keys.map((k) => {
                const bound = members.find((m) => m.id === k.memberId);
                return (
                <tr key={k.id}>
                  <td>
                    <strong>{k.label}</strong>
                    {k.note && <div className="muted">{k.note}</div>}
                  </td>
                  <td><code>{k.tokenPrefix}…</code></td>
                  <td>
                    {k.status === "active" ? (
                      <select
                        aria-label={`Bind ${k.label} to Directory member`}
                        value={k.memberId ?? ""}
                        onChange={(e) => {
                          void apiFetch(`/api/keys/${k.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ memberId: e.target.value || null }),
                          }).then(() => load()).catch((err) => setError(err instanceof Error ? err.message : "Failed to bind key"));
                        }}
                      >
                        <option value="">Unbound</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>{m.name} (@{m.handle})</option>
                        ))}
                      </select>
                    ) : bound ? (
                      <span className="pill accent">{bound.name} (@{bound.handle})</span>
                    ) : (
                      <span className="muted">Unbound</span>
                    )}
                    {bound && k.status === "active" && <div className="muted" style={{ marginTop: 4 }}><span className="pill accent">{bound.name}</span></div>}
                  </td>
                  <td>
                    <div>{k.access === "read" ? "read-only" : "read-write"}</div>
                    <div className="muted">{(k.projectIds ?? []).length ? `projects: ${(k.projectIds ?? []).join(", ")}` : "all projects"}</div>
                    <div className="muted">{(k.labelNames ?? []).length ? `labels: ${(k.labelNames ?? []).join(", ")}` : k.restrictionMode === "deny_all" ? "no matching labels" : "all labels"}</div>
                    {k.status === "active" && (
                      <button
                        type="button"
                        className="secondary sm"
                        onClick={() => {
                          const nextAccess = k.access === "read" ? "write" : "read";
                          void apiFetch(`/api/keys/${k.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ access: nextAccess }),
                          }).then(() => load()).catch((err) => setError(err instanceof Error ? err.message : "Failed to edit scopes"));
                        }}
                      >
                        Toggle access
                      </button>
                    )}
                  </td>
                  <td><span className={`pill ${k.status === "active" ? "ok" : "danger"}`}>{k.status}</span></td>
                  <td className="muted">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "Never"}</td>
                  <td>
                    {k.status === "active" ? (
                      <button type="button" className="danger sm" onClick={() => void handleRevoke(k.id)}>
                        <ShieldOff size={12} /> Revoke
                      </button>
                    ) : (
                      <button type="button" className="danger sm" onClick={() => void handleDelete(k.id, k.label)}>
                        <Trash2 size={12} /> Delete
                      </button>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="table-panel">
        <div className="table-wrap">
          <table className="data-table">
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
              {events.length === 0 ? (
                <tr><td colSpan={5} className="muted">No audit events recorded yet.</td></tr>
              ) : events.map((ev) => (
                <tr key={ev.id}>
                  <td className="muted">{new Date(ev.at).toLocaleString()}</td>
                  <td>{ev.keyLabel || ev.keyId.slice(0, 8)}</td>
                  <td>{ev.kind}</td>
                  <td><code>{ev.tool || "—"}</code></td>
                  <td>{ev.ok === null ? "—" : ev.ok ? <span className="pill ok">ok</span> : <span className="pill danger">error</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
