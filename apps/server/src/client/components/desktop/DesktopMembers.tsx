import { useEffect, useMemo, useRef, useState } from "react";
import {
  apiFetch,
  versionHeaders,
  deriveHandle,
  ROUTING_EVENTS,
  type ApiKeyRecord,
  type AssignmentGroup,
  type BoardNote,
  type DirectoryMember,
  type MemberDeletePreview,
  type MemberKind,
  type RoutingEvent,
  type WebhookDelivery,
  type WebhookPingResult,
} from "../../api";
import { errorMessage } from "../../lib/optional-api";
import { enqueuePage, useInfiniteScroll } from "../../lib/paging";
import { CHANGED_ELSEWHERE_RELOADED, isVersionConflict, versionedFetch } from "../../lib/versioned-fetch";
import { strings } from "../../strings";

export function DesktopMembers({
  members,
  groups,
  notes,
  actorId,
  memberId,
  groupId,
  showGroups,
  loading,
  stale,
  phone,
  onReload,
  onOpenMember,
  onOpenGroups,
  onOpenGroup,
  onOpenBoard,
  onOpenConnect,
}: {
  members: DirectoryMember[];
  groups: AssignmentGroup[];
  notes: BoardNote[];
  actorId: string;
  memberId: string | null;
  groupId: string | null;
  showGroups: boolean;
  loading: boolean;
  stale: boolean;
  phone?: boolean;
  onReload: () => Promise<void>;
  onOpenMember: (id: string) => void;
  onOpenGroups: () => void;
  onOpenGroup: (id: string) => void;
  onOpenBoard: (slice: { group?: string }) => void;
  onOpenConnect: (keyId?: string) => void;
}) {
  const [filter, setFilter] = useState<"all" | "user" | "bot">("all");
  const [adding, setAdding] = useState(false);
  const visible = members.filter((member) => filter === "all" || member.kind === filter);
  const selected = members.find((member) => member.id === memberId) ?? null;
  const selectedGroup = groups.find((group) => group.id === groupId) ?? null;

  if (showGroups) {
    return (
      <DesktopGroups
        groups={groups}
        members={members}
        notes={notes}
        actorId={actorId}
        group={selectedGroup}
        loading={loading}
        phone={phone}
        onReload={onReload}
        onOpenGroup={onOpenGroup}
        onOpenBoard={onOpenBoard}
        onBack={onOpenGroups}
      />
    );
  }

  if (memberId && !selected && !loading) {
    return (
      <div className="empty-state">
        <p>{strings.memberGone}</p>
        <button type="button" onClick={() => onOpenMember("")}>Back to Members</button>
      </div>
    );
  }

  if (selected) {
    return (
      <MemberDetail
        member={selected}
        actorId={actorId}
        actingAsId={actorId}
        phone={phone}
        onReload={onReload}
        onBack={() => onOpenMember("")}
        onOpenConnect={onOpenConnect}
      />
    );
  }

  return (
    <div className={stale ? "is-stale" : ""}>
      <div className="row space-between">
        <div className="sub-tabs" role="tablist" aria-label="Member filter">
          {([["all", strings.allMembers], ["user", strings.people], ["bot", strings.bots]] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? "active" : ""} onClick={() => setFilter(id)}>{label}</button>
          ))}
        </div>
        <button type="button" onClick={() => setAdding(true)}>{strings.addMember}</button>
      </div>
      {adding && <AddMemberForm onCancel={() => setAdding(false)} onCreated={async (id) => { setAdding(false); await onReload(); onOpenMember(id); }} />}
      {loading ? (
        <div className="skeleton-rows" aria-busy="true"><div className="skeleton-card" /><div className="skeleton-card" /></div>
      ) : visible.length === 0 ? (
        <div className="empty-state">
          <p>{strings.noMembers}</p>
          <button type="button" onClick={() => setAdding(true)}>{strings.addMember}</button>
        </div>
      ) : (
        <div className="member-grid">
          {visible.map((member) => (
            <button key={member.id} type="button" className="member-card" onClick={() => onOpenMember(member.id)}>
              <strong>{member.name}</strong>
              <span className="muted">@{member.handle}</span>
              <span className="pill">{member.kind === "bot" ? "Bot" : "Person"}</span>
              <span className="muted">{member.role || "—"}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function AddMemberForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (id: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [handleTouched, setHandleTouched] = useState(false);
  const [kind, setKind] = useState<MemberKind>("bot");
  const [role, setRole] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [bearer, setBearer] = useState("");
  const [hmac, setHmac] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        void apiFetch<{ member: DirectoryMember }>("/api/directory", {
          method: "POST",
          body: JSON.stringify({ name, handle, kind, role, webhookUrl: webhookUrl || undefined, webhookSecret: bearer || undefined, webhookSigningSecret: hmac || undefined }),
        }).then((data) => onCreated(data.member.id)).catch((err) => setError(errorMessage(err, "Failed to add member"))).finally(() => setBusy(false));
      }}
    >
      {error && <div className="error-banner">{error}</div>}
      <div className="field"><label htmlFor="directory-name">Name</label><input id="directory-name" type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoCorrect="on" spellCheck={true} autoComplete="name" value={name} onChange={(e) => { setName(e.target.value); if (!handleTouched) setHandle(deriveHandle(e.target.value)); }} required /></div>
      <div className="field"><label htmlFor="directory-handle">Handle</label><input id="directory-handle" type="text" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="username" value={handle} onChange={(e) => { setHandleTouched(true); setHandle(e.target.value); }} required /></div>
      <div className="field"><label htmlFor="directory-kind">Kind</label><select id="directory-kind" value={kind} onChange={(e) => setKind(e.target.value as MemberKind)}><option value="bot">Bot</option><option value="user">Person</option></select></div>
      <div className="field"><label htmlFor="directory-role">Role</label><input id="directory-role" type="text" inputMode="text" enterKeyHint="next" autoCapitalize="words" autoCorrect="on" spellCheck={true} autoComplete="organization-title" value={role} onChange={(e) => setRole(e.target.value)} /></div>
      <div className="field"><label htmlFor="directory-webhook">Webhook URL</label><input id="directory-webhook" type="url" inputMode="url" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="url" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} /></div>
      <div className="field"><label htmlFor="directory-bearer">Bearer secret</label><input id="directory-bearer" type="password" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={bearer} onChange={(e) => setBearer(e.target.value)} /></div>
      <div className="field"><label htmlFor="directory-hmac">HMAC signing secret</label><input id="directory-hmac" type="password" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={hmac} onChange={(e) => setHmac(e.target.value)} /></div>
      <div className="row">
        <button type="submit" disabled={busy}>{busy ? strings.working : strings.addMember}</button>
        <button type="button" className="secondary" onClick={onCancel}>{strings.cancel}</button>
      </div>
    </form>
  );
}

function MemberDetail({
  member,
  actorId,
  actingAsId,
  phone,
  onReload,
  onBack,
  onOpenConnect,
}: {
  member: DirectoryMember;
  actorId: string;
  actingAsId: string;
  phone?: boolean;
  onReload: () => Promise<void>;
  onBack: () => void;
  onOpenConnect: (keyId?: string) => void;
}) {
  const [name, setName] = useState(member.name);
  const [handle, setHandle] = useState(member.handle);
  const [role, setRole] = useState(member.role);
  const [version, setVersion] = useState(member.version);
  const [webhookUrl, setWebhookUrl] = useState(member.webhookUrl);
  const [bearer, setBearer] = useState("");
  const [hmac, setHmac] = useState("");
  const [labels, setLabels] = useState(member.webhookLabels.join(", "));
  const [events, setEvents] = useState<RoutingEvent[]>(member.webhookEvents);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [shownSecret, setShownSecret] = useState("");
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliveryCursor, setDeliveryCursor] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [preview, setPreview] = useState<MemberDeletePreview | null>(null);
  const [revokeKeys, setRevokeKeys] = useState(true);
  const [loading, setLoading] = useState(true);
  const deliveryQueue = useRef(Promise.resolve());
  const deliveryLoadedCount = useRef(50);
  const deliveryMemberId = useRef(member.id);
  const deliveryCursorRef = useRef<string | null>(null);
  deliveryCursorRef.current = deliveryCursor;
  deliveryMemberId.current = member.id;

  useEffect(() => {
    setName(member.name);
    setHandle(member.handle);
    setRole(member.role);
    setVersion(member.version);
    setWebhookUrl(member.webhookUrl);
    setLabels(member.webhookLabels.join(", "));
    setEvents(member.webhookEvents);
  }, [member]);

  useEffect(() => {
    let cancelled = false;
    const memberId = member.id;
    deliveryLoadedCount.current = 50;
    setLoading(true);
    void enqueuePage(deliveryQueue, async () => {
      if (cancelled) return;
      try {
        const [deliveryData, keyData] = await Promise.all([
          apiFetch<{ deliveries: WebhookDelivery[]; nextCursor?: string | null }>(`/api/webhooks/deliveries?target_type=member&target_id=${encodeURIComponent(memberId)}&limit=50`).catch(() => ({ deliveries: [] as WebhookDelivery[], nextCursor: null })),
          apiFetch<{ keys: ApiKeyRecord[] }>("/api/keys").catch(() => ({ keys: [] as ApiKeyRecord[] })),
        ]);
        if (cancelled || deliveryMemberId.current !== memberId) return;
        const rows = deliveryData.deliveries.filter((row) => row.targetId === memberId);
        deliveryLoadedCount.current = rows.length;
        setDeliveries(rows);
        deliveryCursorRef.current = deliveryData.nextCursor ?? null;
        setDeliveryCursor(deliveryData.nextCursor ?? null);
        setKeys(keyData.keys.filter((key) => key.memberId === memberId));
      } finally {
        if (!cancelled) setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [member.id]);

  async function loadMoreDeliveries() {
    const memberId = member.id;
    await enqueuePage(deliveryQueue, async () => {
      const cursor = deliveryCursorRef.current;
      if (!cursor || deliveryMemberId.current !== memberId) return;
      const data = await apiFetch<{ deliveries: WebhookDelivery[]; nextCursor?: string | null }>(
        `/api/webhooks/deliveries?target_type=member&target_id=${encodeURIComponent(memberId)}&limit=50&cursor=${encodeURIComponent(cursor)}`,
      );
      if (deliveryMemberId.current !== memberId) return;
      setDeliveries((current) => {
        const merged = [...current, ...data.deliveries.filter((row) => !current.some((item) => item.id === row.id))];
        deliveryLoadedCount.current = merged.length;
        return merged;
      });
      deliveryCursorRef.current = data.nextCursor ?? null;
      setDeliveryCursor(data.nextCursor ?? null);
    });
  }

  async function reloadAfterConflict() {
    await onReload();
    setNotice(CHANGED_ELSEWHERE_RELOADED);
  }

  async function saveIdentity() {
    setError("");
    setNotice("");
    try {
      const result = await versionedFetch<{ member: DirectoryMember }>(`/api/directory/${member.id}`, version, {
        method: "PATCH",
        headers: versionHeaders(version),
        body: JSON.stringify({ name, handle, role, actor_id: actorId || undefined }),
      });
      if (result.member?.version) setVersion(result.member.version);
      await onReload();
    } catch (err) {
      if (isVersionConflict(err)) {
        await reloadAfterConflict();
        return;
      }
      setError(errorMessage(err, "Failed to save identity"));
    }
  }

  async function saveWebhook() {
    setError("");
    setNotice("");
    try {
      const result = await versionedFetch<{ member: DirectoryMember; signingSecret?: string }>(`/api/directory/${member.id}`, version, {
        method: "PATCH",
        headers: versionHeaders(version),
        body: JSON.stringify({
          webhookUrl,
          webhookSecret: bearer || undefined,
          webhookSigningSecret: hmac || undefined,
          webhookLabels: labels.split(",").map((item) => item.trim()).filter(Boolean),
          webhookEvents: events,
          generateSigningSecret: !member.hasWebhookSigningSecret && !hmac,
          actor_id: actorId || undefined,
        }),
      });
      if (result.member?.version) setVersion(result.member.version);
      if (result.signingSecret) setShownSecret(result.signingSecret);
      setBearer("");
      await onReload();
    } catch (err) {
      if (isVersionConflict(err)) {
        await reloadAfterConflict();
        return;
      }
      setError(errorMessage(err, "Failed to save webhook"));
    }
  }

  return (
    <div className="member-detail">
      <button type="button" className="secondary sm" onClick={onBack}>Back to Members</button>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}
      {loading && <div className="skeleton-rows" aria-busy="true"><div className="skeleton-row" /></div>}

      <section className="card" id="member-identity">
        <h2>{strings.identity}</h2>
        <div className="field"><label htmlFor="member-name">Name</label><input id="member-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label htmlFor="member-handle">Handle</label><input id="member-handle" value={handle} onChange={(e) => setHandle(e.target.value)} /></div>
        <div className="field"><label htmlFor="member-kind">Kind</label><input id="member-kind" value={member.kind} readOnly /></div>
        <div className="field"><label htmlFor="member-role">Role</label><input id="member-role" value={role} onChange={(e) => setRole(e.target.value)} /></div>
        <button type="button" onClick={() => void saveIdentity()}>{strings.save}</button>
      </section>

      <section className="card" id="member-webhook">
        <h2>{strings.webhook}</h2>
        <div className="field"><label>URL</label><input type="url" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} /></div>
        <div className="field"><label htmlFor="member-bearer">Bearer secret {member.hasWebhookSecret ? "(set)" : "(not set)"}</label><input id="member-bearer" type="password" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={bearer} onChange={(e) => setBearer(e.target.value)} /></div>
        <div className="field"><label htmlFor="member-hmac">HMAC signing secret {member.hasWebhookSigningSecret ? "(set)" : "(not set)"}</label><input id="member-hmac" type="password" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={hmac} onChange={(e) => setHmac(e.target.value)} /></div>
        <p className="muted">HMAC signing secret: {member.hasWebhookSigningSecret ? "Set" : "Not set"}</p>
        {shownSecret && <pre className="code-block">{shownSecret}</pre>}
        <div className="field"><label>Label subscriptions</label><input value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="for:alfred, -watchdog" /></div>
        <fieldset>
          <legend>Events</legend>
          {ROUTING_EVENTS.map((event) => (
            <label key={event} className="row">
              <input
                type="checkbox"
                checked={events.includes(event)}
                onChange={(e) => setEvents(e.target.checked ? [...events, event] : events.filter((item) => item !== event))}
              />
              {event}
            </label>
          ))}
        </fieldset>
        <div className="row">
          <button type="button" onClick={() => void saveWebhook()}>{strings.save}</button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void apiFetch<WebhookPingResult>(`/api/directory/${member.id}/test-webhook`, { method: "POST", body: "{}" })
                .then((result) => setNotice(result.ok ? `HTTP ${result.status}` : result.text))
                .catch((err) => setError(errorMessage(err, "Ping failed")));
            }}
          >
            {strings.testPing}
          </button>
        </div>
      </section>

      <section className="card">
        <h2>{strings.deliveryHistory}</h2>
        {deliveries.length === 0 ? <p className="muted">No deliveries yet.</p> : phone ? (
          <div className="delivery-cards">
            {deliveries.map((row) => (
              <article key={row.id} className="delivery-card">
                <strong>{row.event}</strong>
                <span>{row.status}</span>
                <span className="muted">HTTP {row.httpStatus ?? "—"}</span>
                {!row.ok && <button type="button" className="secondary sm" onClick={() => void apiFetch(`/api/webhooks/deliveries/${row.id}/retry`, { method: "POST" }).then(() => setNotice("Retry queued"))}>Retry</button>}
              </article>
            ))}
          </div>
        ) : (
          <table className="data-table">
            <thead><tr><th>Event</th><th>Status</th><th>HTTP</th><th /></tr></thead>
            <tbody>
              {deliveries.map((row) => (
                <tr key={row.id}>
                  <td>{row.event}</td>
                  <td>{row.status}</td>
                  <td>{row.httpStatus ?? "—"}</td>
                  <td>{!row.ok && <button type="button" className="secondary sm" onClick={() => void apiFetch(`/api/webhooks/deliveries/${row.id}/retry`, { method: "POST" }).then(() => setNotice("Retry queued"))}>Retry</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {deliveryCursor && (
          <DeliveryPager
            phone={Boolean(phone)}
            onLoadMore={() => { void loadMoreDeliveries(); }}
          />
        )}
      </section>

      <section className="card">
        <h2>{strings.boundKeys}</h2>
        {keys.length === 0 ? <p className="muted">No bound keys.</p> : phone ? (
          <div className="bound-key-cards">
            {keys.map((key) => (
              <article key={key.id} className="bound-key-card">
                <button type="button" className="linkish" onClick={() => onOpenConnect(key.id)}>{key.label}</button>
                <code>{key.tokenPrefix}…</code>
                <span>{key.status}</span>
                <span className="muted">{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : strings.never}</span>
              </article>
            ))}
          </div>
        ) : (
          <table className="data-table">
            <thead><tr><th>Label</th><th>{strings.prefix}</th><th>Status</th><th>{strings.lastUsed}</th></tr></thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id}>
                  <td><button type="button" className="linkish" onClick={() => onOpenConnect(key.id)}>{key.label}</button></td>
                  <td><code>{key.tokenPrefix}…</code></td>
                  <td>{key.status}</td>
                  <td>{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : strings.never}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button type="button" className="secondary" onClick={() => onOpenConnect()}>{strings.openInConnect}</button>
      </section>

      <section className="card">
        <h2>{strings.removeMember}</h2>
        <button
          type="button"
          className="danger"
          onClick={() => {
            void apiFetch<MemberDeletePreview>(`/api/directory/${member.id}/delete-preview`)
              .then(setPreview)
              .catch((err) => setError(errorMessage(err, "Preview failed")));
          }}
        >
          {strings.removeMember}
        </button>
        {preview && (
          <div className="card">
            <p>
              Remove {member.handle}? This deletes the member, its webhook URL, Bearer secret, HMAC secret, and label subscriptions.
              {" "}{preview.boundKeys} bound API keys will be revoked. {preview.pendingDeliveries} pending deliveries will be marked dead.
              {" "}{preview.assignedRecords} records will be unassigned. Caller history stays and shows "(deleted member)".
              The member leaves {preview.groups} group{preview.groups === 1 ? "" : "s"}. This cannot be undone.
            </p>
            {actingAsId === member.id && <p>You are acting as this member. Removing it does not sign you out.</p>}
            <label className="row"><input type="checkbox" checked={revokeKeys} onChange={(e) => setRevokeKeys(e.target.checked)} /> Revoke bound keys</label>
            <button
              type="button"
              className="danger"
              onClick={() => {
                void versionedFetch(`/api/directory/${member.id}?revoke_keys=${revokeKeys ? "1" : "0"}`, version, { method: "DELETE", headers: versionHeaders(version) })
                  .then(() => onReload())
                  .then(onBack)
                  .catch(async (err) => {
                    if (isVersionConflict(err)) {
                      await reloadAfterConflict();
                      return;
                    }
                    setError(errorMessage(err, "Remove failed"));
                  });
              }}
            >
              Confirm remove
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function DesktopGroups({
  groups,
  members,
  notes,
  actorId,
  group,
  loading,
  phone,
  onReload,
  onOpenGroup,
  onOpenBoard,
  onBack,
}: {
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  notes: BoardNote[];
  actorId: string;
  group: AssignmentGroup | null;
  loading: boolean;
  phone?: boolean;
  onReload: () => Promise<void>;
  onOpenGroup: (id: string) => void;
  onOpenBoard: (slice: { group?: string }) => void;
  onBack: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const assigned = useMemo(() => (group ? notes.filter((note) => note.groupId === group.id && !note.trashedAt) : []), [group, notes]);

  if (group) {
    return (
      <GroupDetail
        group={group}
        members={members}
        assignedCount={assigned.length}
        actorId={actorId}
        phone={phone}
        onReload={onReload}
        onBack={onBack}
        onOpenBoard={onOpenBoard}
      />
    );
  }

  return (
    <div>
      {error && <div className="error-banner">{error}</div>}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void apiFetch("/api/groups", { method: "POST", body: JSON.stringify({ name, actor_id: actorId || undefined }) })
            .then(() => { setName(""); return onReload(); })
            .catch((err) => setError(errorMessage(err, "Failed to create group")));
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Group Name" required />
        <button type="submit">{strings.addGroup}</button>
      </form>
      {loading ? <div className="skeleton-card" /> : groups.length === 0 ? <p className="empty-state">{strings.noGroups}</p> : (
        <div className="member-grid">
          {groups.map((item) => (
            <button key={item.id} type="button" className="member-card group-card" onClick={() => onOpenGroup(item.id)}>
              <strong>{item.name}</strong>
              <span className="muted">{item.members.length} members</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function GroupDetail({
  group,
  members,
  assignedCount,
  actorId,
  phone: _phone,
  onReload,
  onBack,
  onOpenBoard,
}: {
  group: AssignmentGroup;
  members: DirectoryMember[];
  assignedCount: number;
  actorId: string;
  phone?: boolean;
  onReload: () => Promise<void>;
  onBack: () => void;
  onOpenBoard: (slice: { group?: string }) => void;
}) {
  const [name, setName] = useState(group.name);
  const [url, setUrl] = useState(group.webhookUrl);
  const [labels, setLabels] = useState(group.webhookLabels.join(", "));
  const [addId, setAddId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(group.version);

  useEffect(() => {
    setName(group.name);
    setUrl(group.webhookUrl);
    setLabels(group.webhookLabels.join(", "));
    setVersion(group.version);
  }, [group]);

  async function reloadAfterConflict() {
    await onReload();
    setNotice(CHANGED_ELSEWHERE_RELOADED);
  }

  async function saveGroup(body: Record<string, unknown>) {
    setError("");
    setNotice("");
    try {
      const result = await versionedFetch<{ group: AssignmentGroup }>(`/api/groups/${group.id}`, version, {
        method: "PATCH",
        headers: versionHeaders(version),
        body: JSON.stringify({ ...body, actor_id: actorId || undefined }),
      });
      if (result.group?.version) setVersion(result.group.version);
      await onReload();
    } catch (err) {
      if (isVersionConflict(err)) {
        await reloadAfterConflict();
        return;
      }
      setError(errorMessage(err, "Save failed"));
    }
  }

  return (
    <div className="member-detail">
      <button type="button" className="secondary sm" onClick={onBack}>Back to Groups</button>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}
      <section className="card">
        <h2>Group</h2>
        <div className="field"><label htmlFor="group-name">Name</label><input id="group-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <button type="button" onClick={() => void saveGroup({ name })}>{strings.save}</button>
      </section>
      <section className="card">
        <h2>Roster</h2>
        <ul className="plain-list">
          {group.members.map((member) => (
            <li key={member.id} className="row space-between">
              <span>{member.name}</span>
              <button type="button" className="secondary sm" onClick={() => void versionedFetch<{ version?: number }>(`/api/groups/${group.id}/members/${member.id}`, version, { method: "DELETE", headers: versionHeaders(version) }).then((result) => { if (result.version) setVersion(result.version); return onReload(); }).catch(async (err) => { if (isVersionConflict(err)) { await reloadAfterConflict(); return; } setError(errorMessage(err, "Could not remove member")); })}>Remove</button>
            </li>
          ))}
        </ul>
        <div className="row">
          <select value={addId} onChange={(e) => setAddId(e.target.value)} aria-label={`Add member to ${group.name}`}>
            <option value="">Add member</option>
            {members.filter((member) => !group.members.some((item) => item.id === member.id)).map((member) => (
              <option key={member.id} value={member.id}>{member.name} (@{member.handle})</option>
            ))}
          </select>
          <button type="button" disabled={!addId} onClick={() => void versionedFetch<{ version?: number }>(`/api/groups/${group.id}/members`, version, { method: "POST", headers: versionHeaders(version), body: JSON.stringify({ memberId: addId }) }).then((result) => { if (result.version) setVersion(result.version); setAddId(""); return onReload(); }).catch(async (err) => { if (isVersionConflict(err)) { await reloadAfterConflict(); return; } setError(errorMessage(err, "Could not add member")); })}>Add</button>
        </div>
      </section>
      <section className="card">
        <h2>{strings.webhook}</h2>
        <div className="field"><label>URL</label><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
        <div className="field"><label>Label subscriptions</label><input value={labels} onChange={(e) => setLabels(e.target.value)} /></div>
        <p className="muted">Bearer: {group.hasWebhookBearer ? "Set" : "Not set"}. HMAC: {group.hasWebhookSigningSecret ? "Set" : "Not set"}.</p>
        <div className="row">
          <button type="button" onClick={() => void saveGroup({ webhookUrl: url, webhookLabels: labels.split(",").map((item) => item.trim()).filter(Boolean) })}>{strings.save}</button>
          <button type="button" className="secondary" onClick={() => void apiFetch<WebhookPingResult>(`/api/groups/${group.id}/test-webhook`, { method: "POST", body: "{}" }).then((result) => setNotice(result.ok ? `HTTP ${result.status}` : result.text)).catch((err) => setError(errorMessage(err, "Ping failed")))}>{strings.testPing}</button>
        </div>
      </section>
      <p>
        <button type="button" className="linkish" onClick={() => onOpenBoard({ group: group.name })}>
          {strings.recordsInGroup}: {assignedCount}
        </button>
      </p>
      <button
        type="button"
        className="danger"
        onClick={() => {
          if (!window.confirm(`Delete group ${group.name}? ${assignedCount} records leave this group queue and become unassigned to the group. The records are not deleted. ${group.members.length} roster members stay in the Directory. The group webhook is removed.`)) return;
          void versionedFetch(`/api/groups/${group.id}`, version, { method: "DELETE", headers: versionHeaders(version) }).then(onReload).then(onBack).catch(async (err) => { if (isVersionConflict(err)) { await reloadAfterConflict(); return; } setError(errorMessage(err, "Delete failed")); });
        }}
      >
        Delete group
      </button>
    </div>
  );
}

function DeliveryPager({
  phone,
  onLoadMore,
}: {
  phone: boolean;
  onLoadMore: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function loadMore() {
    if (busy) return;
    setBusy(true);
    try {
      await onLoadMore();
    } finally {
      setBusy(false);
    }
  }
  const sentinel = useInfiniteScroll(phone, () => { void loadMore(); }, busy);
  if (phone) return <div ref={sentinel} className="infinite-sentinel" aria-hidden="true" />;
  return (
    <div className="load-more-row">
      <button type="button" className="secondary" disabled={busy} onClick={() => void loadMore()}>{strings.loadMore}</button>
    </div>
  );
}
