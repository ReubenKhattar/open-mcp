import { useEffect, useMemo, useState } from "react";
import { usePhoneLayout } from "../lib/phone";
import { Bot, Pencil, Plus, Send, Trash2, UserRound, Webhook } from "lucide-react";
import {
  apiFetch,
  deriveHandle,
  ROUTING_EVENTS,
  type BoardSettings,
  type DirectoryMember,
  type MemberDeletePreview,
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
  webhookSigningSecret: "",
  webhookLabels: "",
  generateSigningSecret: false,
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
  const [hookSigningSecret, setHookSigningSecret] = useState("");
  const [hookLabels, setHookLabels] = useState("");
  const [showFirehose, setShowFirehose] = useState(false);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliveryStatus, setDeliveryStatus] = useState("");
  const [deliveryTarget, setDeliveryTarget] = useState("");
  const [deliveryEvent, setDeliveryEvent] = useState("");
  const [shownSecret, setShownSecret] = useState("");
  const [settings, setSettings] = useState<BoardSettings | null>(null);
  const [replayTarget, setReplayTarget] = useState("");
  const [removing, setRemoving] = useState<DirectoryMember | null>(null);
  const [preview, setPreview] = useState<MemberDeletePreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [revokeKeys, setRevokeKeys] = useState(true);
  const [removingBusy, setRemovingBusy] = useState(false);
  const phone = usePhoneLayout();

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

  async function loadSettings() {
    try {
      const data = await apiFetch<{ settings: BoardSettings }>("/api/settings");
      setSettings(data.settings);
    } catch {
      // Settings should not block Directory.
    }
  }

  useEffect(() => {
    void loadHooks();
    void loadSettings();
  }, []);

  useEffect(() => {
    void loadDeliveries();
  }, [deliveryStatus, deliveryTarget, deliveryEvent, refreshToken]);

  useEffect(() => {
    if (!removing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRemove();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [removing, removingBusy]);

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
      webhookSigningSecret: "",
      webhookLabels: member.webhookLabels.join(", "),
      generateSigningSecret: false,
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
        webhookSigningSecret: form.webhookSigningSecret || undefined,
        generateSigningSecret: form.generateSigningSecret || undefined,
        webhookLabels: form.webhookLabels.split(",").map((item) => item.trim()).filter(Boolean),
        webhookEvents: form.webhookEvents,
        upsert: true,
      };
      if (editingId) {
        const saved = await apiFetch<{ member: DirectoryMember; signingSecret?: string }>(`/api/directory/${editingId}`, { method: "PATCH", body: JSON.stringify(payload) });
        if (saved.signingSecret) setShownSecret(saved.signingSecret);
        setNotice(`Updated ${form.name}. They are selectable as Caller, Assigned To, and Watch List immediately.`);
      } else {
        const saved = await apiFetch<{ member: DirectoryMember; signingSecret?: string }>("/api/directory", { method: "POST", body: JSON.stringify(payload) });
        if (saved.signingSecret) setShownSecret(saved.signingSecret);
        setNotice(`Onboarded ${form.name}. They now appear in Caller, Assigned To, Watch List, and Acting as.`);
      }
      resetForm();
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save Directory member");
    }
  }

  async function openRemove(member: DirectoryMember) {
    setError("");
    setPreviewError("");
    setRemoving(member);
    setPreview(null);
    setRevokeKeys(true);
    try {
      const data = await apiFetch<{ preview: MemberDeletePreview }>(`/api/directory/${member.id}/delete-preview`);
      setPreview(data.preview);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Failed to load removal preview");
    }
  }

  function closeRemove() {
    if (removingBusy) return;
    setRemoving(null);
    setPreview(null);
    setPreviewError("");
  }

  async function confirmRemove() {
    if (!removing) return;
    setRemovingBusy(true);
    setError("");
    try {
      await apiFetch(`/api/directory/${removing.id}?revoke_keys=${revokeKeys ? "true" : "false"}`, {
        method: "DELETE",
        body: JSON.stringify({ actor_id: actorId || undefined, revoke_keys: revokeKeys }),
      });
      if (editingId === removing.id) resetForm();
      setRemoving(null);
      setPreview(null);
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove member");
    } finally {
      setRemovingBusy(false);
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
        body: JSON.stringify({
          name: hookName,
          url: hookUrl,
          bearer: hookBearer || undefined,
          signingSecret: hookSigningSecret || undefined,
          webhookLabels: hookLabels.split(",").map((item) => item.trim()).filter(Boolean),
          environment: "all",
        }),
      });
      setHookName("");
      setHookUrl("");
      setHookBearer("");
      setHookSigningSecret("");
      setHookLabels("");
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
          <span className="pill">{member.hasWebhookSigningSecret ? "Signing set" : "No signing"}</span>
          {member.webhookLabels.map((label) => <span key={label} className={`pill ${label.startsWith("-") ? "danger" : "accent"}`}>{label}</span>)}
          {member.lanHttpGrandfathered && <span className="pill warn">LAN http – grandfathered</span>}
        </div>
        {member.webhookUrl && <div className="muted" style={{ marginTop: 6, wordBreak: "break-all" }}>{member.webhookUrl}</div>}
        {ping[member.id] && <div className="muted" style={{ marginTop: 6 }}>{ping[member.id]}</div>}
        <div className="row member-actions" style={{ marginTop: 10 }}>
          <button type="button" className="secondary sm" onClick={() => void handlePing(member)} disabled={!member.webhookUrl}>
            <Send size={12} /> Test Ping
          </button>
          <button type="button" className="secondary sm" onClick={() => startEdit(member)}>
            <Pencil size={12} /> Edit
          </button>
          <button type="button" className="danger sm" onClick={() => void openRemove(member)}>
            <Trash2 size={12} /> Remove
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
          <p>Onboard users and bots in one step: identity, role, webhook URL, Bearer secret, optional HMAC signing secret, label subscriptions, and event preferences.</p>
        </div>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}
      {shownSecret && (
        <div className="success-banner">
          <strong>Copy this signing secret now (shown once):</strong>
          <pre className="code-block">{shownSecret}</pre>
          <button type="button" className="secondary sm" onClick={() => setShownSecret("")}>Dismiss</button>
        </div>
      )}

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
          <div className="row">
            <div className="field">
              <label>HMAC signing secret</label>
              <input type="password" value={form.webhookSigningSecret} onChange={(e) => setForm((prev) => ({ ...prev, webhookSigningSecret: e.target.value }))} placeholder={editingId ? "Leave blank to keep current signing secret" : "Optional"} />
            </div>
            <div className="field" style={{ flex: 2 }}>
              <label>Label subscriptions</label>
              <input value={form.webhookLabels} onChange={(e) => setForm((prev) => ({ ...prev, webhookLabels: e.target.value }))} placeholder="for:local-agent, -watchdog" />
            </div>
          </div>
          <label className="row" style={{ gap: 8, marginBottom: 12 }}>
            <input type="checkbox" checked={form.generateSigningSecret} onChange={(e) => setForm((prev) => ({ ...prev, generateSigningSecret: e.target.checked }))} />
            Generate a signing secret and show it once
          </label>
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
        <p className="muted">Member webhooks are the default routing path. This firehose is an optional audit hook. With no label filters it receives every record change.</p>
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
            <div className="field">
              <label>Signing secret</label>
              <input type="password" value={hookSigningSecret} onChange={(e) => setHookSigningSecret(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="global-hook-label-filters">Label filters</label>
              <input id="global-hook-label-filters" value={hookLabels} onChange={(e) => setHookLabels(e.target.value)} placeholder="for:local-agent, -watchdog" />
            </div>
          </div>
          <p className="muted">Leave empty to receive every record change. Plain labels such as <code>for:alfred</code> are includes: the hook fires only when the record has at least one included label. Prefix with <code>-</code> to exclude, for example <code>-watchdog</code>. Excludes win over includes. Filters use the record labels at event time, including the labels after a label change.</p>
          <button type="submit">Save firehose webhook</button>
        </form>
        <ul className="plain-list">
          {hooks.map((hook) => (
            <li key={hook.id} className="row space-between">
              <span>
                {hook.name} · {hook.url}{hook.hasSigningSecret ? " · signing set" : ""}{hook.lanHttpGrandfathered ? " · LAN http – grandfathered" : ""}
                {hook.webhookLabels.length === 0 ? <span className="pill" style={{ marginLeft: 6 }}>all records</span> : hook.webhookLabels.map((label) => (
                  <span key={label} className={`pill ${label.startsWith("-") ? "danger" : "accent"}`} style={{ marginLeft: 6 }}>{label}</span>
                ))}
              </span>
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
            <option value="pending">Pending</option>
            <option value="retrying">Retrying</option>
            <option value="delivered">Delivered</option>
            <option value="dead">Dead</option>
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
          <input aria-label="Replay failed deliveries for target id" value={replayTarget} onChange={(e) => setReplayTarget(e.target.value)} placeholder="Target id for replay all failed" />
          <button
            type="button"
            className="secondary sm"
            onClick={() => {
              void apiFetch("/api/webhooks/deliveries/replay-failed", {
                method: "POST",
                body: JSON.stringify({ targetId: replayTarget || undefined }),
              })
                .then(() => loadDeliveries())
                .catch((err) => setError(err instanceof Error ? err.message : "Replay failed"));
            }}
          >
            Replay all failed
          </button>
        </div>
        {phone && <div className="phone-card-list" aria-label="Delivery cards">
          {deliveries.length === 0 ? <p className="muted">No webhook deliveries recorded yet.</p> : deliveries.map((d) => (
            <article key={d.id} className="record-card">
              <div className="row space-between">
                <strong>{d.targetName || d.targetId || d.targetType}</strong>
                <span className={`pill ${d.status === "delivered" ? "ok" : d.status === "retrying" || d.status === "pending" ? "warn" : "danger"}`}>{d.status}</span>
              </div>
              <div className="muted">{d.event} · {d.targetType}</div>
              <div className="muted">{d.errorMessage || d.deadReason || d.targetUrl}</div>
              {d.status !== "delivered" && (
                <button type="button" className="secondary sm" onClick={() => {
                  void apiFetch(`/api/webhooks/deliveries/${d.id}/retry`, { method: "POST" })
                    .then(() => loadDeliveries())
                    .catch((err) => setError(err instanceof Error ? err.message : "Retry failed"));
                }}>Replay</button>
              )}
            </article>
          ))}
        </div>}
        {!phone && <div className="table-wrap desktop-table">
          <table className="data-table delivery-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Target</th>
                <th>Event</th>
                <th>Delivery</th>
                <th>HTTP</th>
                <th>Attempts</th>
                <th>Next / Error</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {deliveries.length === 0 ? (
                <tr><td colSpan={8} className="muted">No webhook deliveries recorded yet.</td></tr>
              ) : deliveries.map((d) => (
                <tr key={d.id}>
                  <td><span className={`pill ${d.status === "delivered" ? "ok" : d.status === "retrying" || d.status === "pending" ? "warn" : "danger"}`}>{d.status}</span></td>
                  <td>
                    <strong>{d.targetName || d.targetId || d.targetType}</strong>
                    <div className="muted">{d.targetType} · {d.targetUrl}</div>
                    {d.lanHttpGrandfathered && <span className="pill warn">LAN http – grandfathered</span>}
                  </td>
                  <td>{d.event}</td>
                  <td>
                    <div className="muted">{d.id}</div>
                    <div className="muted">event {d.eventId || "—"}</div>
                  </td>
                  <td>{d.httpStatus ?? "—"}</td>
                  <td>{d.attemptCount}</td>
                  <td className="muted">{d.nextAttemptAt ? `next ${d.nextAttemptAt}` : d.errorMessage || d.deadReason || "—"}</td>
                  <td>
                    {d.status !== "delivered" && (
                      <button
                        type="button"
                        className="secondary sm"
                        onClick={() => {
                          void apiFetch(`/api/webhooks/deliveries/${d.id}/retry`, { method: "POST" })
                            .then(() => loadDeliveries())
                            .catch((err) => setError(err instanceof Error ? err.message : "Retry failed"));
                        }}
                      >
                        Replay
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h2>LAN webhook settings</h2>
        <p className="muted">
          Plain HTTP is allowed for loopback by default. Enable LAN HTTP only on a trusted network so Board can reach Docker or LAN receivers at private addresses, <code>.local</code>, or <code>host.docker.internal</code>. This setting only governs plain HTTP. HTTPS to private or loopback addresses is allowed because TLS binds identity. Public hosts still require HTTPS. Reserved addresses such as <code>0.0.0.0/8</code> and <code>::</code> are rejected.
        </p>
        <label className="row" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={Boolean(settings?.allowLanHttp)}
            onChange={(e) => {
              const allowLanHttp = e.target.checked;
              void apiFetch<{ settings: BoardSettings }>("/api/settings", {
                method: "PATCH",
                body: JSON.stringify({ allowLanHttp }),
              })
                .then((data) => setSettings(data.settings))
                .catch((err) => setError(err instanceof Error ? err.message : "Failed to update settings"));
            }}
          />
          Allow plain HTTP webhooks to LAN / Docker / .local targets
        </label>
        <p className="muted" style={{ marginTop: 12 }}>
          Turning LAN HTTP off does not stop already-stored private HTTP targets. Those stay marked <strong>LAN http – grandfathered</strong> until you revoke them.
        </p>
        <label className="row" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={Boolean(settings?.revokeGrandfatheredLanHttp)}
            onChange={(e) => {
              const revokeGrandfatheredLanHttp = e.target.checked;
              void apiFetch<{ settings: BoardSettings }>("/api/settings", {
                method: "PATCH",
                body: JSON.stringify({ revokeGrandfatheredLanHttp }),
              })
                .then((data) => {
                  setSettings(data.settings);
                  return Promise.all([onReload(), loadHooks(), loadDeliveries()]);
                })
                .catch((err) => setError(err instanceof Error ? err.message : "Failed to update settings"));
            }}
          />
          Revoke grandfathered LAN HTTP targets
        </label>
        <button
          type="button"
          className="secondary sm"
          style={{ marginTop: 8 }}
          onClick={() => {
            void apiFetch("/api/webhooks/revoke-grandfathered-lan-http", { method: "POST", body: "{}" })
              .then(() => apiFetch<{ settings: BoardSettings }>("/api/settings"))
              .then((data) => {
                setSettings(data.settings);
                return Promise.all([onReload(), loadHooks(), loadDeliveries()]);
              })
              .catch((err) => setError(err instanceof Error ? err.message : "Failed to revoke grandfathered LAN HTTP"));
          }}
        >
          Revoke grandfathered LAN HTTP now
        </button>
      </div>

      {removing && (
        <>
          <div className="drawer-backdrop" onClick={closeRemove} />
          <div className="modal-panel" role="dialog" aria-labelledby="remove-member-title" aria-modal="true">
            <div className="modal-head">
              <div>
                <h2 id="remove-member-title">Remove {removing.name}</h2>
                <p className="muted">@{removing.handle} · {removing.kind}</p>
              </div>
              <button type="button" className="icon-btn" onClick={closeRemove} aria-label="Close">×</button>
            </div>
            <div className="modal-body">
              {previewError && <div className="error-banner">{previewError}</div>}
              {!preview && !previewError && <p className="muted">Loading removal preview…</p>}
              {preview && (
                <>
                  <p>This permanently removes <strong>{preview.member.name}</strong> from the Directory.</p>
                  <ul className="remove-effects">
                    <li>Webhook URL, Bearer secret, HMAC signing secret, and label subscriptions are removed.</li>
                    <li>
                      {preview.boundKeys} bound API key{preview.boundKeys === 1 ? "" : "s"}
                      {revokeKeys ? " will be revoked." : " will be unbound; the actor falls back to the key label."}
                    </li>
                    <li>{preview.pendingDeliveries} pending or retrying deliver{preview.pendingDeliveries === 1 ? "y" : "ies"} will be dropped as dead (`member_deleted`).</li>
                    <li>{preview.assignedRecords} record{preview.assignedRecords === 1 ? "" : "s"} will be unassigned. The records themselves stay.</li>
                    <li>{preview.watchListRecords} Watch List reference{preview.watchListRecords === 1 ? "" : "s"} will be cleared.</li>
                    <li>{preview.callerRecords} Caller reference{preview.callerRecords === 1 ? "" : "s"} will stay on the records and show as a deleted member.</li>
                    <li>Removed from {preview.groups} Assignment Group{preview.groups === 1 ? "" : "s"}.</li>
                  </ul>
                  <label className="row" style={{ gap: 8, marginTop: 12 }}>
                    <input type="checkbox" checked={revokeKeys} onChange={(e) => setRevokeKeys(e.target.checked)} />
                    Revoke bound API keys (uncheck to unbind only)
                  </label>
                  {actorId === removing.id && (
                    <div className="error-banner" style={{ marginTop: 12 }}>
                      You are acting as this member. Removing it will unbind that identity. Confirm only if you intend to remove yourself.
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="row modal-actions">
              <button type="button" className="danger" disabled={!preview || removingBusy} onClick={() => void confirmRemove()}>
                {removingBusy ? "Removing…" : `Remove ${removing.name}`}
              </button>
              <button type="button" className="secondary" onClick={closeRemove} disabled={removingBusy}>Cancel</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
