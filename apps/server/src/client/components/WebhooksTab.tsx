import { useEffect, useState } from "react";
import { apiFetch, type NoteHookRecord } from "../api";

export function WebhooksTab() {
  const [hooks, setHooks] = useState<NoteHookRecord[]>([]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [bearer, setBearer] = useState("");
  const [environment, setEnvironment] = useState<"all" | "preview" | "production">("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    setError("");
    try {
      const data = await apiFetch<{ hooks: NoteHookRecord[] }>("/api/hooks");
      setHooks(data.hooks);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load webhooks");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await apiFetch("/api/hooks", {
        method: "POST",
        body: JSON.stringify({ name, url, bearer: bearer || undefined, environment }),
      });
      setName("");
      setUrl("");
      setBearer("");
      setNotice("Webhook saved with AES-256-GCM encrypted bearer.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save webhook");
    }
  }

  async function handleDelete(id: string) {
    setError("");
    try {
      await apiFetch(`/api/hooks/${id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete webhook");
    }
  }

  async function handleTest(id: string) {
    setError("");
    setNotice("");
    try {
      const res = await apiFetch<{ ok: boolean; text: string }>(`/api/hooks/${id}/test`, { method: "POST" });
      if (res.ok) setNotice(res.text);
      else setError(res.text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test failed");
    }
  }

  return (
    <div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="card">
        <h2>Global Webhooks</h2>
        <p className="muted">
          Global webhooks receive JSON notifications whenever any note or handoff is created, updated, or completed. For group-specific routing, configure a webhook on an Assignment Group.
        </p>
        <form onSubmit={handleAdd}>
          <div className="row">
            <div className="field">
              <label>Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Slack Relay" required />
            </div>
            <div className="field" style={{ flex: 2 }}>
              <label>Webhook URL</label>
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/webhook" required />
            </div>
            <div className="field">
              <label>Environment</label>
              <select value={environment} onChange={(e) => setEnvironment(e.target.value as "all" | "preview" | "production")}>
                <option value="all">All</option>
                <option value="production">Production</option>
                <option value="preview">Preview</option>
              </select>
            </div>
          </div>
          <div className="row space-between">
            <input
              type="password"
              value={bearer}
              onChange={(e) => setBearer(e.target.value)}
              placeholder="Optional Bearer Secret (encrypted at rest)"
              style={{ flex: 1, minWidth: 200 }}
            />
            <button type="submit">Add Webhook</button>
          </div>
        </form>
      </div>

      <div className="card">
        <h2>Configured Webhooks</h2>
        {hooks.length === 0 ? (
          <p className="muted">No global webhooks configured.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>URL</th>
                  <th>Env</th>
                  <th>Secret</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {hooks.map((h) => (
                  <tr key={h.id}>
                    <td><strong>{h.name}</strong></td>
                    <td className="muted" style={{ wordBreak: "break-all" }}>{h.url}</td>
                    <td><span className="pill">{h.environment}</span></td>
                    <td>{h.hasBearer ? <span className="pill ok">Encrypted</span> : <span className="muted">None</span>}</td>
                    <td>
                      <div className="row">
                        <button type="button" className="secondary sm" onClick={() => handleTest(h.id)}>
                          Test
                        </button>
                        <button type="button" className="danger sm" onClick={() => handleDelete(h.id)}>
                          Delete
                        </button>
                      </div>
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
