import { useEffect, useMemo, useState } from "react";
import { apiFetch, type ApiKeyRecord, type DirectoryMember, type ProjectRecord } from "../../api";
import { copyText } from "../../lib/clipboard";
import { errorMessage, optionalFetch } from "../../lib/optional-api";
import { strings } from "../../strings";

type EndpointChoice = "same" | "container" | "other" | "custom";
type ClientTab = "rakazo" | "claude" | "cursor" | "http";

const ENDPOINT_KEY = "open-mcp-connect-endpoint";

function defaultChoice(): EndpointChoice {
  const host = window.location.hostname;
  if (host === "host.docker.internal") return "container";
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "same";
  if (window.location.protocol === "https:") return "other";
  return "same";
}

function endpointFor(choice: EndpointChoice, custom: string, publicUrl: string): string {
  const port = window.location.port || (window.location.protocol === "https:" ? "443" : "80");
  if (choice === "same") return `http://127.0.0.1:${port === "80" || port === "443" ? window.location.port || "3000" : port}`;
  if (choice === "container") return `http://host.docker.internal:${window.location.port || "3000"}`;
  if (choice === "other") return publicUrl.replace(/\/$/, "");
  return custom.replace(/\/$/, "");
}

export function DesktopConnect({
  mcpUrl,
  serverName,
  publicUrl,
  members,
  projects,
  refreshToken,
  highlightKeyId,
  phone,
}: {
  mcpUrl: string;
  serverName: string;
  publicUrl: string;
  members: DirectoryMember[];
  projects: ProjectRecord[];
  refreshToken: number;
  highlightKeyId: string | null;
  phone?: boolean;
}) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [memberId, setMemberId] = useState("");
  const [access, setAccess] = useState<"read" | "write">("write");
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [labelNames, setLabelNames] = useState("");
  const [secret, setSecret] = useState("");
  const [createdKeyId, setCreatedKeyId] = useState("");
  const [choice, setChoice] = useState<EndpointChoice>(() => {
    try {
      return (localStorage.getItem(ENDPOINT_KEY) as EndpointChoice) || defaultChoice();
    } catch {
      return defaultChoice();
    }
  });
  const [custom, setCustom] = useState(mcpUrl.replace(/\/mcp$/, ""));
  const [tab, setTab] = useState<ClientTab>("rakazo");
  const [copied, setCopied] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [testResult, setTestResult] = useState("");
  const [testing, setTesting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [rotatedOldKey, setRotatedOldKey] = useState<{ id: string; label: string; prefix: string; stillActive: boolean } | null>(null);
  const [rotateNotice, setRotateNotice] = useState("");
  const [rotateError, setRotateError] = useState("");

  const endpoint = endpointFor(choice, custom, publicUrl);
  const otherUnavailable = choice === "other" && !publicUrl;
  const displayKey = secret || "omcp_YOUR_API_KEY";

  const snippet = useMemo(() => {
    const url = `${endpoint}/mcp`;
    if (tab === "claude") {
      return JSON.stringify({
        mcpServers: {
          [serverName]: {
            command: "npx",
            args: ["-y", "mcp-remote", url, "--header", `Authorization: Bearer ${displayKey}`],
          },
        },
      }, null, 2);
    }
    return JSON.stringify({
      mcpServers: {
        [serverName]: {
          url,
          headers: { Authorization: `Bearer ${displayKey}` },
        },
      },
    }, null, 2);
  }, [tab, endpoint, serverName, displayKey]);

  async function load() {
    setError("");
    try {
      const data = await apiFetch<{ keys: ApiKeyRecord[] }>("/api/keys");
      setKeys(data.keys);
      setStale(false);
    } catch (err) {
      setError(errorMessage(err, "Failed to load keys"));
      setStale(keys.length > 0);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [refreshToken]);

  useEffect(() => {
    try {
      localStorage.setItem(ENDPOINT_KEY, choice);
    } catch {
      // Ignore storage access issues.
    }
  }, [choice]);

  async function copy(value: string, id: string) {
    const ok = await copyText(value);
    setCopied(ok ? id : "");
    setCopyStatus(ok ? strings.copied : strings.copyFailed);
    window.setTimeout(() => {
      setCopied("");
      setCopyStatus("");
    }, 2000);
  }

  return (
    <div className={`desktop-connect ${stale ? "is-stale" : ""}`}>
      <div className="sr-only" aria-live="polite">{copyStatus}</div>
      {error && (
        <div className="error-banner">
          {error}
          <button type="button" className="secondary sm" onClick={() => void load()}>{strings.retry}</button>
        </div>
      )}

      <section className="card">
        <h2>{strings.endpointChooser}</h2>
        <div className="row">
          {([
            ["same", strings.sameMachine],
            ["container", strings.container],
            ["other", strings.otherDevices],
            ["custom", strings.customEndpoint],
          ] as const).map(([id, labelText]) => (
            <button key={id} type="button" className={choice === id ? "active" : "secondary"} onClick={() => setChoice(id)}>{labelText}</button>
          ))}
        </div>
        {choice === "custom" && <input value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Custom endpoint" />}
        {otherUnavailable ? <p className="muted">{strings.publicUrlNeeded}</p> : <p><code>{endpoint}</code></p>}
      </section>

      <section className="card">
        <h2>{strings.createKey}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void apiFetch<{ key: ApiKeyRecord; token: string }>("/api/keys", {
              method: "POST",
              body: JSON.stringify({
                label,
                note,
                memberId: memberId || undefined,
                access,
                projectIds,
                labelNames: labelNames.split(",").map((item) => item.trim()).filter(Boolean),
              }),
            }).then((data) => {
              setSecret(data.token);
              setCreatedKeyId(data.key.id);
              setLabel("");
              setNote("");
              return load();
            }).catch((err) => setError(errorMessage(err, "Failed to create key")));
          }}
        >
          <div className="field"><label htmlFor="key-label">Key Label</label><input id="key-label" type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={label} onChange={(e) => setLabel(e.target.value)} required /></div>
          <div className="field"><label htmlFor="key-note">Note</label><input id="key-note" type="text" inputMode="text" enterKeyHint="done" autoCapitalize="sentences" autoCorrect="on" spellCheck={true} autoComplete="off" placeholder="Where this key is used" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="field">
            <label htmlFor="key-member">Bind to member</label>
            <select id="key-member" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">Unbound</option>
              {members.map((member) => <option key={member.id} value={member.id}>{member.name} (@{member.handle})</option>)}
            </select>
          </div>
          <div className="field">
            <label>Access</label>
            <select value={access} onChange={(e) => setAccess(e.target.value as "read" | "write")}>
              <option value="write">{strings.readWrite}</option>
              <option value="read">{strings.readOnly}</option>
            </select>
          </div>
          <div className="field">
            <label>Project restriction</label>
            <select multiple value={projectIds} onChange={(e) => setProjectIds(Array.from(e.target.selectedOptions).map((option) => option.value))} aria-label="Project restriction">
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div className="field"><label>Label restriction</label><input value={labelNames} onChange={(e) => setLabelNames(e.target.value)} placeholder="Empty means every label" /></div>
          <button type="submit">{strings.createKey}</button>
        </form>
        {secret && (
          <div className="success-banner">
            <strong>{strings.keyShownOnce}</strong>
            <pre className="code-block">{secret}</pre>
            <button type="button" className="secondary sm" onClick={() => void copy(secret, "secret")}>{copied === "secret" ? strings.copied : strings.copy}</button>
            <button type="button" className="secondary sm" onClick={() => setSecret("")}>{strings.dismiss}</button>
          </div>
        )}
        {rotatedOldKey && (
          <div className="success-banner" id="rotate-old-key">
            {rotateError && <div className="error-banner">{rotateError}</div>}
            {rotateNotice && <p>{rotateNotice}</p>}
            {rotatedOldKey.stillActive ? (
              <>
                <p>The old key {rotatedOldKey.label} ({rotatedOldKey.prefix}…) is still active until revoked.</p>
                <button
                  type="button"
                  className="danger sm"
                  onClick={() => {
                    const copiedAway = secret ? "" : " The new secret is no longer on this page. Revoking the old key now can lock the client out.";
                    if (!window.confirm(`Revoke old key ${rotatedOldKey.label} (${rotatedOldKey.prefix}…)? The new key stays active.${copiedAway}`)) return;
                    setRotateError("");
                    void apiFetch(`/api/keys/${rotatedOldKey.id}/revoke`, { method: "POST" })
                      .then(() => {
                        setRotateNotice(`Old key ${rotatedOldKey.label} revoked.`);
                        setRotatedOldKey({ ...rotatedOldKey, stillActive: false });
                        return load();
                      })
                      .catch((err) => setRotateError(errorMessage(err, "Revoke failed")));
                  }}
                >
                  Revoke old key
                </button>
              </>
            ) : (
              <p>The old key {rotatedOldKey.label} ({rotatedOldKey.prefix}…) is revoked. The new key stays active.</p>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <h2>API keys</h2>
        {loading ? (
          <div className="skeleton-rows" aria-busy="true"><div className="skeleton-row" /><div className="skeleton-row" /></div>
        ) : keys.length === 0 ? (
          <div className="empty-state">
            <p>{strings.noKeys}</p>
          </div>
        ) : phone ? (
          <div className="key-cards">
            {keys.map((key) => {
              const bound = members.find((member) => member.id === key.memberId);
              return (
                <article key={key.id} className={`key-card ${highlightKeyId === key.id ? "selected" : ""}`}>
                  <strong>{key.label}</strong>
                  <span className="muted">{key.note || "—"}</span>
                  <code>{key.tokenPrefix}…</code>
                  <span className="muted">{bound ? `${bound.name} (@${bound.handle})` : "Unbound"}</span>
                  <span>{key.access === "read" ? strings.readOnly : strings.readWrite}</span>
                  <span className={`pill ${key.status === "active" ? "ok" : "danger"}`}>{key.status}</span>
                  <span className="muted">{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : strings.never}</span>
                  <KeyActions
                    keyRecord={key}
                    secret={secret}
                    editingId={editingId}
                    projects={projects}
                    members={members}
                    onEdit={() => setEditingId(key.id)}
                    onCloseEdit={() => setEditingId(null)}
                    onReload={load}
                    onError={setError}
                    onRotated={(next) => {
                      if (next.token) setSecret(next.token);
                      if (next.keyId) setCreatedKeyId(next.keyId);
                      setRotatedOldKey(next.old);
                    }}
                    onRotateStart={() => { setRotateError(""); setRotateNotice(""); }}
                  />
                </article>
              );
            })}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Note</th>
                  <th>{strings.prefix}</th>
                  <th>{strings.fingerprint}</th>
                  <th>Space</th>
                  <th>Member</th>
                  <th>Access</th>
                  <th>Restrictions</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>{strings.lastUsed}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => {
                  const bound = members.find((member) => member.id === key.memberId);
                  return (
                    <tr key={key.id} className={highlightKeyId === key.id ? "selected" : ""}>
                      <td><strong>{key.label}</strong></td>
                      <td className="muted">{key.note || "—"}</td>
                      <td><code>{key.tokenPrefix}…</code></td>
                      <td><code>{key.fingerprint || "—"}</code></td>
                      <td>{key.spaceId || "default"}</td>
                      <td>{bound ? `${bound.name} (@${bound.handle})` : "Unbound"}</td>
                      <td>{key.access === "read" ? strings.readOnly : strings.readWrite}</td>
                      <td className="muted">{(key.projectIds?.length || key.labelNames?.length) ? `${key.projectIds?.length ?? 0} projects, ${key.labelNames?.length ?? 0} labels` : "All"}</td>
                      <td><span className={`pill ${key.status === "active" ? "ok" : "danger"}`}>{key.status}</span></td>
                      <td className="muted">{new Date(key.createdAt).toLocaleString()}</td>
                      <td className="muted">{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : strings.never}</td>
                      <td>
                        <KeyActions
                          keyRecord={key}
                          secret={secret}
                          editingId={editingId}
                          projects={projects}
                          members={members}
                          onEdit={() => setEditingId(key.id)}
                          onCloseEdit={() => setEditingId(null)}
                          onReload={load}
                          onError={setError}
                          onRotated={(next) => {
                            if (next.token) setSecret(next.token);
                            if (next.keyId) setCreatedKeyId(next.keyId);
                            setRotatedOldKey(next.old);
                          }}
                          onRotateStart={() => { setRotateError(""); setRotateNotice(""); }}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Client snippets</h2>
        <div className="sub-tabs">
          {([
            ["rakazo", "Rakazo"],
            ["claude", "Claude Desktop"],
            ["cursor", "Cursor"],
            ["http", "HTTP"],
          ] as const).map(([id, labelText]) => (
            <button key={id} type="button" className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{labelText}</button>
          ))}
        </div>
        <pre className="code-block"><code>{snippet}</code></pre>
        <button type="button" className="secondary sm" onClick={() => void copy(snippet, "snippet")}>{copied === "snippet" ? strings.copied : strings.copy}</button>
      </section>

      <section className="card">
        <h2>{strings.testConnection}</h2>
        <button
          type="button"
          disabled={testing || otherUnavailable}
          onClick={() => {
            setTesting(true);
            setTestResult("");
            void optionalFetch<{ result?: string; text?: string }>("/api/connect/test", {
              method: "POST",
              body: JSON.stringify({ endpoint, keyId: createdKeyId || undefined, secret: secret || undefined }),
            }).then((data) => {
              if (!data) {
                setTestResult(`Tested ${endpoint}/mcp — connection test is unavailable on this server`);
                return;
              }
              setTestResult(data.result || data.text || `Tested ${endpoint}/mcp`);
            }).catch((err) => setTestResult(`Tested ${endpoint}/mcp — ${errorMessage(err, "failed")}`)).finally(() => setTesting(false));
          }}
        >
          {testing ? strings.working : strings.testConnection}
        </button>
        {testResult && <p>{testResult}</p>}
      </section>

      <section className="card">
        <h2>{strings.pollingFallback}</h2>
        <p>Webhooks are the default. When a client cannot receive a webhook, poll changes.</p>
        <pre className="code-block">{`GET ${endpoint}/api/changes\nMCP list_changes`}</pre>
      </section>
    </div>
  );
}

function KeyActions({
  keyRecord,
  secret,
  editingId,
  projects,
  members,
  onEdit,
  onCloseEdit,
  onReload,
  onError,
  onRotated,
  onRotateStart,
}: {
  keyRecord: ApiKeyRecord;
  secret: string;
  editingId: string | null;
  projects: ProjectRecord[];
  members: DirectoryMember[];
  onEdit: () => void;
  onCloseEdit: () => void;
  onReload: () => Promise<void>;
  onError: (message: string) => void;
  onRotated: (next: { token?: string; keyId?: string; old: { id: string; label: string; prefix: string; stillActive: boolean } }) => void;
  onRotateStart: () => void;
}) {
  return (
    <>
      <div className="row">
        {keyRecord.status === "active" && (
          <>
            <button type="button" className="secondary sm" onClick={onEdit}>{strings.editScopes}</button>
            <button
              type="button"
              className="secondary sm"
              onClick={() => {
                const next = window.prompt("Relabel key", keyRecord.label);
                if (!next) return;
                void apiFetch(`/api/keys/${keyRecord.id}`, { method: "PATCH", body: JSON.stringify({ label: next, note: keyRecord.note }) }).then(onReload).catch((err) => onError(errorMessage(err, "Relabel failed")));
              }}
            >
              {strings.relabel}
            </button>
            <button
              type="button"
              className="secondary sm"
              onClick={() => {
                onRotateStart();
                void apiFetch<{
                  token?: string;
                  key?: ApiKeyRecord;
                  oldKeyStillActive?: boolean;
                  old_key_still_active?: boolean;
                  oldKeyId?: string;
                  old_key_id?: string;
                  oldKeyPrefix?: string;
                  old_key_prefix?: string;
                  oldKey?: { id?: string; tokenPrefix?: string; token_prefix?: string };
                }>(`/api/keys/${keyRecord.id}/rotate`, { method: "POST" })
                  .then((data) => {
                    const oldId = data.oldKeyId || data.old_key_id || data.oldKey?.id || keyRecord.id;
                    const oldPrefix = data.oldKeyPrefix || data.old_key_prefix || data.oldKey?.tokenPrefix || data.oldKey?.token_prefix || keyRecord.tokenPrefix;
                    const stillActive = data.oldKeyStillActive ?? data.old_key_still_active ?? true;
                    onRotated({
                      token: data.token,
                      keyId: data.key?.id,
                      old: { id: oldId, label: keyRecord.label, prefix: oldPrefix, stillActive },
                    });
                    return onReload();
                  })
                  .catch((err) => onError(errorMessage(err, "Rotate failed")));
              }}
            >
              {strings.rotate}
            </button>
            <button
              type="button"
              className="danger sm"
              onClick={() => {
                const warning = secret ? "" : " The new secret is no longer on this page. Revoking the old key now can lock the client out.";
                if (!window.confirm(`Revoke key ${keyRecord.label} (${keyRecord.tokenPrefix}…)? Clients using this key stop immediately.${warning}`)) return;
                void apiFetch(`/api/keys/${keyRecord.id}/revoke`, { method: "POST" }).then(onReload).catch((err) => onError(errorMessage(err, "Revoke failed")));
              }}
            >
              {strings.revoke}
            </button>
          </>
        )}
        {keyRecord.status === "revoked" && (
          <button
            type="button"
            className="danger sm"
            onClick={() => {
              if (!window.confirm(`Delete revoked key ${keyRecord.label}? The audit history keeps the label and prefix. The key cannot be restored.`)) return;
              void apiFetch(`/api/keys/${keyRecord.id}`, { method: "DELETE" }).then(onReload).catch((err) => onError(errorMessage(err, "Delete failed")));
            }}
          >
            Delete
          </button>
        )}
      </div>
      {editingId === keyRecord.id && (
        <ScopeEditor
          keyRecord={keyRecord}
          projects={projects}
          members={members}
          onClose={onCloseEdit}
          onSaved={() => { onCloseEdit(); void onReload(); }}
          onError={onError}
        />
      )}
    </>
  );
}

function ScopeEditor({
  keyRecord,
  projects,
  members,
  onClose,
  onSaved,
  onError,
}: {
  keyRecord: ApiKeyRecord;
  projects: ProjectRecord[];
  members: DirectoryMember[];
  onClose: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}) {
  const [access, setAccess] = useState<"read" | "write">(keyRecord.access ?? "write");
  const [projectIds, setProjectIds] = useState<string[]>(keyRecord.projectIds ?? []);
  const [labelNames, setLabelNames] = useState((keyRecord.labelNames ?? []).join(", "));
  const [memberId, setMemberId] = useState(keyRecord.memberId ?? "");
  const [note, setNote] = useState(keyRecord.note);

  return (
    <form
      className="scope-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void apiFetch(`/api/keys/${keyRecord.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            note,
            memberId: memberId || null,
            access,
            projectIds,
            labelNames: labelNames.split(",").map((item) => item.trim()).filter(Boolean),
          }),
        }).then(onSaved).catch((err) => onError(errorMessage(err, "Failed to save scopes")));
      }}
    >
      <div className="field"><label>Note</label><input value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <div className="field">
        <label>Member</label>
        <select value={memberId} onChange={(e) => setMemberId(e.target.value)} aria-label={`Bind ${keyRecord.label} to Directory member`}>
          <option value="">Unbound</option>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name} (@{member.handle})</option>)}
        </select>
      </div>
      <div className="field">
        <label>Access</label>
        <select value={access} onChange={(e) => setAccess(e.target.value as "read" | "write")}>
          <option value="write">{strings.readWrite}</option>
          <option value="read">{strings.readOnly}</option>
        </select>
      </div>
      <div className="field">
        <label>Projects</label>
        <select multiple value={projectIds} onChange={(e) => setProjectIds(Array.from(e.target.selectedOptions).map((option) => option.value))}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </div>
      <div className="field"><label>Labels</label><input value={labelNames} onChange={(e) => setLabelNames(e.target.value)} /></div>
      <div className="row">
        <button type="submit">{strings.save}</button>
        <button type="button" className="secondary" onClick={onClose}>{strings.cancel}</button>
      </div>
    </form>
  );
}
