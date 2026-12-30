import { useEffect, useState } from "react";
import { Plus, Send, Trash2, Webhook } from "lucide-react";
import { apiFetch, versionHeaders, type NoteHookRecord } from "../api";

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
      setNotice("Webhook saved.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save webhook");
    }
  }

  async function handleDelete(id: string) {
    setError("");
    try {
      const hook = hooks.find((item) => item.id === id);
      await apiFetch(`/api/hooks/${id}`, { method: "DELETE", headers: versionHeaders(hook?.version) });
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
      <div className="page-head">
        <div>
          <h2>Webhooks</h2>
          <p>Global notifications fire when records are created, updated, or completed.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="card">
        <h2><Webhook size={16} /> Add Webhook</h2>
        <form onSubmit={handleAdd}>
          <div className="row">
            <div className="field">
              <label>Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="field" style={{ flex: 2 }}>
              <label>URL</label>
              <input value={url} onChange={(e) => setUrl(e.target.value)} required />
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
            <input type="password" value={bearer} onChange={(e) => setBearer(e.target.value)} placeholder="Optional bearer secret" style={{ flex: 1 }} />
            <button type="submit"><Plus size={14} /> Add Webhook</button>
          </div>
        </form>
      </div>

      <div className="table-panel">
        <div className="table-wrap">
          <table className="data-table">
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
              {hooks.length === 0 ? (
                <tr><td colSpan={5} className="muted">No global webhooks configured.</td></tr>
              ) : hooks.map((h) => (
                <tr key={h.id}>
                  <td><strong>{h.name}</strong></td>
                  <td className="muted">{h.url}</td>
                  <td><span className="pill">{h.environment}</span></td>
                  <td>{h.hasBearer ? <span className="pill ok">Encrypted</span> : <span className="muted">None</span>}</td>
                  <td>
                    <div className="row">
                      <button type="button" className="secondary sm" onClick={() => void handleTest(h.id)}><Send size={12} /> Test</button>
                      <button type="button" className="danger sm" onClick={() => void handleDelete(h.id)}><Trash2 size={12} /> Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
