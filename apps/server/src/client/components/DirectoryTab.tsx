import { useEffect, useMemo, useState } from "react";
import { Bot, Pencil, Plus, Send, Trash2, UserRound, Webhook } from "lucide-react";
import {
  apiFetch,
  deriveHandle,
  ROUTING_EVENTS,
  type DirectoryMember,
  type MemberKind,
  type NoteHookRecord,
  type RoutingEvent,
  type WebhookDelivery,
  type WebhookPingResult,
} from "../api";

const EMPTY_FORM = {
  name: "",
  handle: "",
  handleTouched: false,
  kind: "bot" as MemberKind,
  role: "",
  webhookUrl: "",
  webhookSecret: "",
  webhookEvents: [...ROUTING_EVENTS] as RoutingEvent[],
};

export function DirectoryTab({
  members,
  actorId,
  refreshToken = 0,
  onReload,
}: {
  members: DirectoryMember[];
  actorId: string;
  refreshToken?: number;
  onReload: () => Promise<void>;
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ping, setPing] = useState<Record<string, string>>({});
  const [hooks, setHooks] = useState<NoteHookRecord[]>([]);
  const [hookName, setHookName] = useState("");
  const [hookUrl, setHookUrl] = useState("");
  const [hookBearer, setHookBearer] = useState("");
  const [showFirehose, setShowFirehose] = useState(false);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliveryStatus, setDeliveryStatus] = useState("");
  const [deliveryTarget, setDeliveryTarget] = useState("");
  const [deliveryEvent, setDeliveryEvent] = useState("");

  const users = useMemo(() => members.filter((m) => m.kind === "user"), [members]);
  const bots = useMemo(() => members.filter((m) => m.kind === "bot"), [members]);

  async function loadHooks() {
    try {
      const data = await apiFetch<{ hooks: NoteHookRecord[] }>("/api/hooks");
      setHooks(data.hooks);
    } catch {
      // Optional firehose settings should not block Directory.
    }
  }

  async function loadDeliveries() {
    try {
      const params = new URLSearchParams();
      if (deliveryStatus) params.set("status", deliveryStatus);
      if (deliveryTarget) params.set("target_type", deliveryTarget);
      if (deliveryEvent) params.set("event", deliveryEvent);
      const data = await apiFetch<{ deliveries: WebhookDelivery[] }>(`/api/webhooks/deliveries?${params.toString()}`);
      setDeliveries(data.deliveries);
    } catch {
      // Delivery log should not block Directory.
    }
  }

  useEffect(() => {
    void loadHooks();
  }, []);

  useEffect(() => {
    void loadDeliveries();
  }, [deliveryStatus, deliveryTarget, deliveryEvent, refreshToken]);

  function startEdit(member: DirectoryMember) {
    setEditingId(member.id);
    setForm({
      name: member.name,
      handle: member.handle,
      handleTouched: true,
      kind: member.kind,
      role: member.role,
      webhookUrl: member.webhookUrl,
      webhookSecret: "",
      webhookEvents: member.webhookEvents.length ? member.webhookEvents : [...ROUTING_EVENTS],
    });
  }

  function resetForm() {
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      const payload = {
        name: form.name,
        handle: form.handle || deriveHandle(form.name),
        kind: form.kind,
        role: form.role,
        webhookUrl: form.webhookUrl,
        webhookSecret: form.webhookSecret || undefined,
        webhookEvents: form.webhookEvents,
        upsert: true,
      };
      if (editingId) {
        await apiFetch(`/api/directory/${editingId}`, { method: "PATCH", body: JSON.stringify(payload) });
        setNotice(`Updated ${form.name}. They are selectable as Caller, Assigned To, and Watch List immediately.`);
      } else {
        await apiFetch("/api/directory", { method: "POST", body: JSON.stringify(payload) });
        setNotice(`Onboarded ${form.name}. They now appear in Caller, Assigned To, Watch List, and Acting as.`);
      }
      resetForm();
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save Directory member");
    }
  }

  async function handleDelete(member: DirectoryMember) {
    setError("");
    try {
      await apiFetch(`/api/directory/${member.id}`, { method: "DELETE" });
      if (editingId === member.id) resetForm();
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete member");
    }
  }

  async function handlePing(member: DirectoryMember) {
    setPing((prev) => ({ ...prev, [member.id]: "Pinging…" }));
    try {
      const result = await apiFetch<WebhookPingResult>(`/api/directory/${member.id}/test-webhook`, {
        method: "POST",
        body: JSON.stringify({ actor_id: actorId || undefined }),
      });
      await loadDeliveries();
      setPing((prev) => ({
        ...prev,
        [member.id]: `${result.ok ? "OK" : "Failed"} · HTTP ${result.status ?? "n/a"} · ${result.latencyMs}ms`,
      }));
    } catch (err) {
      setPing((prev) => ({
        ...prev,
        [member.id]: err instanceof Error ? err.message : "Ping failed",
      }));
    }
  }

  async function handleAddHook(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch("/api/hooks", {
        method: "POST",
        body: JSON.stringify({ name: hookName, url: hookUrl, bearer: hookBearer || undefined, environment: "all" }),
      });
      setHookName("");
      setHookUrl("");
      setHookBearer("");
      await loadHooks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save global webhook");
    }
  }

  function toggleEvent(event: RoutingEvent) {
    setForm((prev) => ({
      ...prev,
      webhookEvents: prev.webhookEvents.includes(event)
        ? prev.webhookEvents.filter((item) => item !== event)
        : [...prev.webhookEvents, event],
    }));
  }

  function renderMember(member: DirectoryMember) {
    const Icon = member.kind === "bot" ? Bot : UserRound;
    return (
      <article key={member.id} className="member-card">
        <div className="row space-between">
          <div className="row">
            <span className="member-avatar"><Icon size={16} /></span>
            <div>
              <strong>{member.name}</strong>
              <div className="muted">@{member.handle}{member.role ? ` · ${member.role}` : ""}</div>
            </div>
          </div>
          <span className={`pill ${member.kind === "bot" ? "accent" : ""}`}>{member.kind}</span>
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <span className={`pill ${member.webhookUrl ? "ok" : ""}`}>
            {member.webhookUrl ? "Webhook ready" : "No webhook"}
          </span>
          <span className="pill">{member.hasWebhookSecret ? "Secret set" : "No secret"}</span>
        </div>
        {member.webhookUrl && <div className="muted" style={{ marginTop: 6, wordBreak: "break-all" }}>{member.webhookUrl}</div>}
        {ping[member.id] && <div className="muted" style={{ marginTop: 6 }}>{ping[member.id]}</div>}
        <div className="row" style={{ marginTop: 10 }}>
          <button type="button" className="secondary sm" onClick={() => void handlePing(member)} disabled={!member.webhookUrl}>
            <Send size={12} /> Test Ping
          </button>
          <button type="button" className="secondary sm" onClick={() => startEdit(member)}>
            <Pencil size={12} /> Edit
          </button>
          <button type="button" className="danger sm" onClick={() => void handleDelete(member)}>
            <Trash2 size={12} /> Delete
          </button>
        </div>
      </article>
    );
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Directory</h2>
          <p>Onboard users and bots in one step: identity, role, webhook URL, Bearer secret, and event preferences.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      <div className="card">
        <h2>{editingId ? "Edit member" : "Add user or bot"}</h2>
        <form onSubmit={handleSave}>
          <div className="row">
            <div className="field">
              <label htmlFor="directory-name">Name</label>
              <input
                id="directory-name"
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    name,
                    handle: prev.handleTouched ? prev.handle : deriveHandle(name),
                  }));
                }}
                required
                placeholder="e.g. Alfred"
              />
            </div>
            <div className="field">
              <label htmlFor="directory-handle">Handle</label>
              <input
                id="directory-handle"
                value={form.handle}
                onChange={(e) => setForm((prev) => ({ ...prev, handle: e.target.value, handleTouched: true }))}
                placeholder="auto-derived from name"
              />
            </div>
            <div className="field">
              <label>Kind</label>
              <select value={form.kind} onChange={(e) => setForm((prev) => ({ ...prev, kind: e.target.value as MemberKind }))}>
                <option value="bot">Bot</option>
                <option value="user">User</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="directory-role">Role</label>
              <input id="directory-role" value={form.role} onChange={(e) => setForm((prev) => ({ ...prev, role: e.target.value }))} placeholder="Software Engineer" />
            </div>
          </div>
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>Webhook URL</label>
              <input value={form.webhookUrl} onChange={(e) => setForm((prev) => ({ ...prev, webhookUrl: e.target.value }))} placeholder="https://example.com/hooks/agent" />
            </div>
            <div className="field">
              <label>Bearer secret</label>
              <input type="password" value={form.webhookSecret} onChange={(e) => setForm((prev) => ({ ...prev, webhookSecret: e.target.value }))} placeholder={editingId ? "Leave blank to keep current secret" : "Optional"} />
            </div>
          </div>
          <div className="field">
            <label>Event preferences</label>
            <div className="watch-picker">
              {ROUTING_EVENTS.map((event) => (
                <button
                  key={event}
                  type="button"
                  className={`chip ${form.webhookEvents.includes(event) ? "active" : ""}`}
                  onClick={() => toggleEvent(event)}
                >
                  {event.replace("_", " ")}
                </button>
              ))}
            </div>
          </div>
          <div className="row">
            <button type="submit"><Plus size={14} /> {editingId ? "Save member" : "Onboard member"}</button>
            {editingId && <button type="button" className="secondary" onClick={resetForm}>Cancel</button>}
          </div>
        </form>
      </div>

      <div className="grid-2">
        <section>
          <h3 className="section-label">Users</h3>
          <div className="member-grid">
            {users.length === 0 ? <p className="muted">No users yet. First-run setup seeds the owner here.</p> : users.map(renderMember)}
          </div>
        </section>
        <section>
          <h3 className="section-label">Bots</h3>
          <div className="member-grid">
            {bots.length === 0 ? <p className="muted">No bots yet. Use the form above to onboard a bot and webhook together.</p> : bots.map(renderMember)}
          </div>
        </section>
      </div>

      <details className="card firehose-panel" open={showFirehose} onToggle={(e) => setShowFirehose((e.target as HTMLDetailsElement).open)}>
        <summary><Webhook size={14} /> Optional global firehose webhook</summary>
        <p className="muted">Member webhooks are the default routing path. This firehose is an optional audit hook for every record change.</p>
        <form onSubmit={handleAddHook}>
          <div className="row">
            <div className="field">
              <label>Name</label>
              <input value={hookName} onChange={(e) => setHookName(e.target.value)} required />
            </div>
            <div className="field" style={{ flex: 2 }}>
              <label>URL</label>
              <input value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} required />
            </div>
            <div className="field">
              <label>Bearer secret</label>
              <input type="password" value={hookBearer} onChange={(e) => setHookBearer(e.target.value)} />
            </div>
          </div>
          <button type="submit">Save firehose webhook</button>
        </form>
        <ul className="plain-list">
          {hooks.map((hook) => (
            <li key={hook.id} className="row space-between">
              <span>{hook.name} · {hook.url}</span>
              <button type="button" className="danger sm" onClick={() => void apiFetch(`/api/hooks/${hook.id}`, { method: "DELETE" }).then(loadHooks)}>Delete</button>
            </li>
          ))}
        </ul>
      </details>

      <div className="table-panel" style={{ marginTop: 16 }}>
        <div className="page-head" style={{ padding: "0.85rem 1rem 0" }}>
          <div>
            <h2>Webhook Delivery Log</h2>
            <p>Every member, group, and firehose delivery is recorded. Failures stay visible and can be retried.</p>
          </div>
        </div>
        <div className="row" style={{ padding: "0 1rem 0.75rem" }}>
          <select aria-label="Filter deliveries by status" value={deliveryStatus} onChange={(e) => setDeliveryStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="ok">Succeeded</option>
            <option value="failed">Failed</option>
          </select>
          <select aria-label="Filter deliveries by target" value={deliveryTarget} onChange={(e) => setDeliveryTarget(e.target.value)}>
            <option value="">All targets</option>
            <option value="member">Member</option>
            <option value="group">Group</option>
            <option value="global">Global</option>
          </select>
          <select aria-label="Filter deliveries by event" value={deliveryEvent} onChange={(e) => setDeliveryEvent(e.target.value)}>
            <option value="">All events</option>
            {["created", "assigned", "reassigned", "reopened", "closed", "blocked", "status_changed", "comment", "work_note", "test"].map((event) => (
              <option key={event} value={event}>{event.replaceAll("_", " ")}</option>
            ))}
          </select>
          <button type="button" className="secondary sm" onClick={() => void loadDeliveries()}>Refresh</button>
        </div>
        <div className="table-wrap">
          <table className="data-table delivery-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Target</th>
                <th>Event</th>
                <th>HTTP</th>
                <th>Latency</th>
                <th>Attempts</th>
                <th>Error</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {deliveries.length === 0 ? (
                <tr><td colSpan={8} className="muted">No webhook deliveries recorded yet.</td></tr>
              ) : deliveries.map((d) => (
                <tr key={d.id}>
                  <td><span className={`pill ${d.ok ? "ok" : "danger"}`}>{d.ok ? "ok" : "failed"}</span></td>
                  <td>
                    <strong>{d.targetName || d.targetId || d.targetType}</strong>
                    <div className="muted">{d.targetType} · {d.targetUrl}</div>
                  </td>
                  <td>{d.event}</td>
                  <td>{d.httpStatus ?? "—"}</td>
                  <td>{d.latencyMs}ms</td>
                  <td>{d.attemptCount}</td>
                  <td className="muted">{d.errorMessage || "—"}</td>
                  <td>
                    {!d.ok && (
                      <button
                        type="button"
                        className="secondary sm"
                        onClick={() => {
                          void apiFetch(`/api/webhooks/deliveries/${d.id}/retry`, { method: "POST" })
                            .then(() => loadDeliveries())
                            .catch((err) => setError(err instanceof Error ? err.message : "Retry failed"));
                        }}
                      >
                        Retry
                      </button>
                    )}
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
