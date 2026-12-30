import { useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, getApiSpaceId, versionHeaders, type AppConfig, type BoardSettings, type DirectoryMember, type NoteHookRecord, type WebhookDelivery } from "../../api";
import { backupDownloadName } from "../../lib/backup-download";
import { errorMessage, optionalFetch } from "../../lib/optional-api";
import { enqueuePage, parseAuditRows, useInfiniteScroll } from "../../lib/paging";
import type { SpaceRecord } from "../../lib/space";
import { CHANGED_ELSEWHERE_RELOADED, isVersionConflict, versionedFetch } from "../../lib/versioned-fetch";
import type { ThemePreference } from "../../lib/theme";
import { strings } from "../../strings";

function spaceVersion(space: SpaceRecord | null | undefined): number | undefined {
  if (!space) return undefined;
  const version = (space as SpaceRecord & { version?: number }).version;
  return typeof version === "number" ? version : undefined;
}

interface SessionRow {
  id: string;
  createdAt?: string;
  lastSeenAt?: string;
  userAgent?: string;
  current?: boolean;
}

interface AuditRow {
  id: string;
  at: string;
  actorLabel?: string;
  actor_label?: string;
  action: string;
  entityType?: string;
  entity_type?: string;
  summary: string;
  spaceId?: string;
  space_id?: string;
}

interface BackupRow {
  id: string;
  filename?: string;
  fileName?: string;
  file_name?: string;
  status: string;
  reason?: string;
  createdAt?: string;
  created_at?: string;
  error?: string;
}

export function DesktopSettings({
  config,
  members,
  spaces,
  actingAsId,
  theme,
  section,
  spaceDetailId,
  firstRunIncomplete,
  phone,
  onActingAs,
  onTheme,
  onLogout,
  onSpacesChanged,
  onResumeFirstRun,
  onRestartFirstRun,
}: {
  config: AppConfig;
  members: DirectoryMember[];
  spaces: SpaceRecord[];
  actingAsId: string;
  theme: ThemePreference;
  section: string | null;
  spaceDetailId: string | null;
  firstRunIncomplete: boolean;
  phone?: boolean;
  onActingAs: (id: string) => void;
  onTheme: (theme: ThemePreference) => void;
  onLogout: () => void;
  onSpacesChanged: () => Promise<void>;
  onResumeFirstRun: () => void;
  onRestartFirstRun: () => void;
}) {
  const [settings, setSettings] = useState<BoardSettings | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await apiFetch<{ settings: BoardSettings }>("/api/settings");
      setSettings(data.settings);
    } catch (err) {
      setError(errorMessage(err, "Failed to load settings"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!section) return;
    document.getElementById(`settings-${section}`)?.scrollIntoView({ block: "start" });
  }, [section, loading]);

  async function patchSettings(body: Record<string, unknown>) {
    setError("");
    try {
      const data = await apiFetch<{ settings: BoardSettings }>("/api/settings", { method: "PATCH", body: JSON.stringify(body) });
      setSettings(data.settings);
      setNotice("Saved");
    } catch (err) {
      setError(errorMessage(err, "Save failed"));
    }
  }

  return (
    <div className="desktop-settings">
      {error && <div className="error-banner">{error}<button type="button" className="secondary sm" onClick={() => void load()}>{strings.retry}</button></div>}
      {notice && <div className="success-banner">{notice}</div>}
      {loading && <div className="skeleton-rows" aria-busy="true"><div className="skeleton-row" /><div className="skeleton-row" /></div>}

      <section className="card" id="settings-session">
        <h2>{strings.session}</h2>
        <label className="field">
          <span>{strings.actingAs}</span>
          <select value={actingAsId} onChange={(e) => onActingAs(e.target.value)} aria-label={strings.actingAs}>
            <option value="">Select me</option>
            {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{strings.theme}</span>
          <select value={theme} onChange={(e) => onTheme(e.target.value as ThemePreference)} aria-label="Settings theme">
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">System</option>
          </select>
        </label>
        {config.authRequired && <button type="button" className="secondary" onClick={onLogout}>{strings.signOut}</button>}
      </section>

      <SpacesSection spaces={spaces} detailId={spaceDetailId} onChanged={onSpacesChanged} onError={setError} />
      <TimezoneSection settings={settings} onSave={patchSettings} />
      <PublicUrlSection settings={settings} config={config} onSaved={() => load()} />
      <SecuritySection config={config} settings={settings} onError={setError} onNotice={setNotice} />
      <NetworkSection settings={settings} onSave={patchSettings} onError={setError} />
      <DeliverySection settings={settings} onSave={patchSettings} phone={phone} />
      <HooksSection />
      <AuditSection spaces={spaces} phone={phone} />
      <BackupsSection phone={phone} />
      <DangerSection spaces={spaces} />

      <section className="card" id="settings-about">
        <h2>{strings.about}</h2>
        <p>{config.serverName} · {config.appName}</p>
        <p className="muted">{config.toolCount} tools · {config.driver}</p>
        <p className="muted">{config.publicUrl}</p>
      </section>

      <section className="card" id="settings-first-run">
        <h2>{strings.firstRun}</h2>
        {firstRunIncomplete ? (
          <button type="button" onClick={onResumeFirstRun}>{strings.resumeFirstRun}</button>
        ) : (
          <button type="button" className="secondary" onClick={onRestartFirstRun}>{strings.restartFirstRun}</button>
        )}
      </section>
    </div>
  );
}

function SpacesSection({
  spaces,
  detailId,
  onChanged,
  onError,
}: {
  spaces: SpaceRecord[];
  detailId: string | null;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const detail = spaces.find((space) => space.id === detailId) ?? null;
  const [renameId, setRenameId] = useState("");
  const [renameName, setRenameName] = useState("");
  const [deleteId, setDeleteId] = useState("");
  const [deleteTyped, setDeleteTyped] = useState("");
  const deleting = spaces.find((space) => space.id === deleteId) ?? null;
  return (
    <section className="card" id="settings-spaces">
      <h2>{strings.spaces}</h2>
      <ul className="plain-list">
        {spaces.map((space) => (
          <li key={space.id}>
            {space.name} <span className="muted">{space.slug}</span>
            <button type="button" className="secondary sm" onClick={() => { setRenameId(space.id); setRenameName(space.name); }}>Rename</button>
            <button
              type="button"
              className="danger sm"
              disabled={spaces.length <= 1 || space.id === "spc_default" || space.isDefault}
              onClick={() => { setDeleteId(space.id); setDeleteTyped(""); }}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
      {detail && <p>Managing {detail.name}</p>}
      {renameId && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void apiFetch(`/api/spaces/${renameId}`, { method: "PATCH", headers: versionHeaders(spaceVersion(spaces.find((space) => space.id === renameId))), body: JSON.stringify({ name: renameName }) })
              .then(() => { setRenameId(""); return onChanged(); })
              .catch((err) => {
                if (isVersionConflict(err)) {
                  void onChanged();
                  onError(CHANGED_ELSEWHERE_RELOADED);
                  return;
                }
                onError(errorMessage(err, "Could not rename Space"));
              });
          }}
        >
          <input value={renameName} onChange={(e) => setRenameName(e.target.value)} aria-label="Rename Space" />
          <button type="submit">Save name</button>
        </form>
      )}
      {deleting && (
        <div>
          <p>{`Delete Space ${deleting.name}? Type ${deleting.name} to confirm. Board saves an encrypted backup of this Space first, then deletes its records, members, groups, projects, labels, hooks, and API keys. Keys that were already revoked stay revoked. Active keys can be recovered by restoring that backup. Other Spaces stay. A Board audit entry remains.`}</p>
          <input id="space-delete-confirm" value={deleteTyped} onChange={(e) => setDeleteTyped(e.target.value)} aria-label="Type the Space name to delete" />
          <button
            type="button"
            className="danger"
            disabled={deleteTyped !== deleting.name}
            onClick={() => {
              void apiFetch(`/api/spaces/${deleting.id}/delete-preview`)
                .then(() => apiFetch(`/api/spaces/${deleting.id}`, { method: "DELETE", headers: versionHeaders(spaceVersion(deleting)), body: JSON.stringify({ confirm: deleteTyped }) }))
                .then(() => { setDeleteId(""); return onChanged(); })
                .catch((err) => {
                  if (isVersionConflict(err)) {
                    void onChanged();
                    onError(CHANGED_ELSEWHERE_RELOADED);
                    return;
                  }
                  onError(errorMessage(err, "Could not delete Space"));
                });
            }}
          >
            Delete Space
          </button>
        </div>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void apiFetch("/api/spaces", { method: "POST", body: JSON.stringify({ name, slug }) })
            .then(() => { setName(""); setSlug(""); return onChanged(); })
            .catch((err) => onError(errorMessage(err, "Add Space is unavailable until Spaces land.")));
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Personal" aria-label="Space name" />
        <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="personal" aria-label="Space slug" />
        <button type="submit">{strings.addSpace}</button>
      </form>
    </section>
  );
}

function TimezoneSection({ settings, onSave }: { settings: BoardSettings | null; onSave: (body: Record<string, unknown>) => Promise<void> }) {
  const [timezone, setTimezone] = useState(settings?.timezone ?? "");
  useEffect(() => { setTimezone(settings?.timezone ?? ""); }, [settings?.timezone]);
  return (
    <section className="card" id="settings-timezone">
      <h2>{strings.timezone}</h2>
      {!settings?.timezone && <p className="muted">{strings.confirmTimezone}</p>}
      <div className="field">
        <label htmlFor="board-timezone">IANA timezone</label>
        <input id="board-timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="America/New_York" />
      </div>
      <button type="button" onClick={() => void onSave({ timezone, timezoneConfirmed: true })}>{strings.save}</button>
    </section>
  );
}

function PublicUrlSection({
  settings,
  config,
  onSaved,
}: {
  settings: BoardSettings | null;
  config: AppConfig;
  onSaved: () => Promise<void>;
}) {
  const [value, setValue] = useState(settings?.publicUrl ?? "");
  const [host, setHost] = useState("");
  const [hosts, setHosts] = useState<{ host: string; https: boolean }[]>([]);
  const [pending, setPending] = useState(Boolean(config.hostAllowlistPending));
  const [warning, setWarning] = useState(config.hostAllowlistWarning ?? "");
  const [error, setError] = useState("");
  useEffect(() => { setValue(settings?.publicUrl ?? ""); }, [settings?.publicUrl]);
  useEffect(() => {
    void apiFetch<{ hosts: { host: string; https: boolean }[]; hostAllowlistPending?: boolean; hostAllowlistWarning?: string }>("/api/allowed-hosts")
      .then((data) => {
        setHosts(data.hosts ?? []);
        setPending(Boolean(data.hostAllowlistPending));
        setWarning(data.hostAllowlistWarning ?? "");
      })
      .catch(() => undefined);
  }, []);
  return (
    <section className="card" id="settings-public-url">
      <h2>{strings.publicUrl}</h2>
      {pending && (
        <div className="error-banner" role="alert">
          {warning || "No public or tailnet host is registered. Host checks stay off until you register one."}
        </div>
      )}
      <p className="muted">Current reachable URL: {config.publicUrl || "unset"}. Changing Public URL can leave an installed phone app on the old origin until it is reinstalled. A wrong host can lock out browser sessions. Do not save an https Public URL while this browser is on http, and do not register a public host as http.</p>
      {error && <div className="error-banner">{error}</div>}
      <div className="field">
        <label htmlFor="public-url">{strings.publicUrl}</label>
        <input id="public-url" type="url" inputMode="url" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="url" value={value} onChange={(e) => setValue(e.target.value)} />
      </div>
      <button
        type="button"
        onClick={() => {
          const currentHost = settings?.publicUrl || config.publicUrl || window.location.host;
          const next = value || "the environment value";
          if (!window.confirm(`Change Public URL from ${currentHost} to ${next}? A wrong host can lock out browser sessions.`)) return;
          setError("");
          void apiFetch("/api/public-url", {
            method: "PATCH",
            body: JSON.stringify({ publicUrl: value, public_url: value, confirmPublicUrl: true }),
          }).then(() => onSaved()).catch((err) => setError(hostErrorMessage(err, "Could not save Public URL")));
        }}
      >
        {strings.save}
      </button>
      <h3>Allowed hosts</h3>
      <p className="muted">A public or tailnet host must use https. Loopback and host.docker.internal may use http. Registering a public host as http locks out that host's browser writes.</p>
      {hosts.length === 0 ? <p className="muted">No extra hosts are registered yet.</p> : (
        <ul className="plain-list">
          {hosts.map((item) => <li key={item.host}>{item.host}{item.https ? " · https" : ""}</li>)}
        </ul>
      )}
      <div className="field">
        <label htmlFor="allowed-host">Host to register</label>
        <input id="allowed-host" type="text" inputMode="url" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={host} onChange={(e) => setHost(e.target.value)} placeholder="board.tailnet.ts.net" />
      </div>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          const next = host.trim();
          if (!next) return;
          if (!window.confirm(`Register host ${next}? Browser sessions must use a registered host.`)) return;
          setError("");
          void apiFetch<{ hosts: { host: string; https: boolean }[]; hostAllowlistPending?: boolean }>("/api/allowed-hosts", {
            method: "POST",
            body: JSON.stringify({ host: next, confirm: true }),
          }).then((data) => {
            setHosts(data.hosts ?? []);
            setPending(Boolean(data.hostAllowlistPending));
            setHost("");
            return onSaved();
          }).catch((err) => setError(hostErrorMessage(err, "Could not register host")));
        }}
      >
        Register host
      </button>
    </section>
  );
}

function hostErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError && (err.status === 409 || err.code === "host_scheme_conflict")) {
    return "That host change would lock you out.";
  }
  return errorMessage(err, fallback);
}

function SecuritySection({
  config,
  settings,
  onError,
  onNotice,
}: {
  config: AppConfig;
  settings: BoardSettings | null;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void optionalFetch<{ sessions: SessionRow[] }>("/api/sessions")
      .then((data) => setSessions(data?.sessions ?? []))
      .catch((err) => onError(errorMessage(err, "Failed to load devices")))
      .finally(() => setLoading(false));
  }, [onError]);

  return (
    <section className="card" id="settings-security">
      <h2>{strings.security}</h2>
      <p className="muted">Trust proxy: {settings?.trustProxy ? "on" : "off"}. Insecure open admin: {config.insecureOpenAdmin ? "on" : "off"}.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (next !== confirm) {
            onError("Passwords differ");
            return;
          }
          void apiFetch("/api/auth/password", {
            method: "POST",
            body: JSON.stringify({ currentPassword: current, password: next, confirm }),
          }).then(() => {
            setCurrent("");
            setNext("");
            setConfirm("");
            onNotice("Password saved");
          }).catch((err) => onError(errorMessage(err, "Password change is unavailable until auth lands.")));
        }}
      >
        {config.authRequired && (
          <div className="field"><label htmlFor="current-password">Current password</label><input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></div>
        )}
        <div className="field"><label htmlFor="new-password">New password</label><input id="new-password" type="password" inputMode="text" enterKeyHint="next" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></div>
        <div className="field"><label htmlFor="confirm-password">Confirm password</label><input id="confirm-password" type="password" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></div>
        <button type="submit">{config.authRequired ? strings.changePassword : strings.setPassword}</button>
      </form>
      <h3>{strings.boardTokens}</h3>
      <ul className="plain-list">
        <li>ADMIN_TOKEN: {settings?.tokens?.adminTokenSet ? "Set" : "Not set"}</li>
        <li>MCP_TOKEN: {settings?.tokens?.mcpTokenSet ? "Set" : "Not set"}{settings?.tokens?.mcpTokenSpace ? ` · Space ${settings.tokens.mcpTokenSpace}` : ""}</li>
      </ul>
      <h3>{strings.devices}</h3>
      {loading ? <div className="skeleton-row" /> : sessions.length === 0 ? <p className="muted">No device list is available yet.</p> : (
        <ul className="plain-list">
          {sessions.map((session) => (
            <li key={session.id} className="row space-between">
              <span>{session.userAgent || session.id}{session.current ? " (this device)" : ""}</span>
              <button
                type="button"
                className="secondary sm"
                onClick={() => void apiFetch(`/api/sessions/${session.id}`, { method: "DELETE" }).then(() => {
                  if (session.current) {
                    window.location.reload();
                    return;
                  }
                  setSessions((rows) => rows.filter((row) => row.id !== session.id));
                })}
              >
                {strings.signOut}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="secondary" onClick={() => void apiFetch("/api/sessions", { method: "DELETE" }).then(() => onNotice("Signed out other devices")).catch((err) => onError(errorMessage(err, "Sign out all is unavailable")))}>{strings.signOutAll}</button>
    </section>
  );
}

function NetworkSection({
  settings,
  onSave,
  onError,
}: {
  settings: BoardSettings | null;
  onSave: (body: Record<string, unknown>) => Promise<void>;
  onError: (message: string) => void;
}) {
  return (
    <section className="card" id="settings-network">
      <h2>{strings.network}</h2>
      <label className="row">
        <input
          type="checkbox"
          checked={Boolean(settings?.allowLanHttp)}
          onChange={(e) => void onSave({ allowLanHttp: e.target.checked })}
        />
        Allow LAN HTTP webhook targets
      </label>
      <p className="muted">Grandfathered LAN HTTP targets: {settings?.grandfatheredTargetCount ?? 0}</p>
      <button
        type="button"
        className="danger"
        onClick={() => {
          if (!window.confirm("Revoke grandfathered LAN HTTP targets? Stored webhook URLs stop receiving deliveries until they are changed to HTTPS or LAN HTTP is turned back on.")) return;
          void apiFetch("/api/webhooks/revoke-grandfathered-lan-http", { method: "POST" }).catch((err) => onError(errorMessage(err, "Revoke failed")));
        }}
      >
        Revoke grandfathered LAN HTTP
      </button>
    </section>
  );
}

function DeliverySection({ settings, onSave, phone }: { settings: BoardSettings | null; onSave: (body: Record<string, unknown>) => Promise<void>; phone?: boolean }) {
  const [attempts, setAttempts] = useState(String(settings?.webhookMaxAttempts ?? 8));
  const [retry, setRetry] = useState(String(settings?.webhookRetryMs ?? 15000));
  const [maxAge, setMaxAge] = useState(String(settings?.webhookMaxAgeMs ?? 86400000));
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deliveryQueue = useRef(Promise.resolve());
  const deliveryLoadedCount = useRef(50);
  const deliveryCursorRef = useRef<string | null>(null);
  deliveryCursorRef.current = cursor;
  useEffect(() => {
    setAttempts(String(settings?.webhookMaxAttempts ?? 8));
    setRetry(String(settings?.webhookRetryMs ?? 15000));
    setMaxAge(String(settings?.webhookMaxAgeMs ?? 86400000));
  }, [settings]);
  async function load(next?: string | null) {
    await enqueuePage(deliveryQueue, async () => {
      const cursorToLoad = next ? deliveryCursorRef.current : null;
      setBusy(true);
      try {
        if (next) {
          if (!cursorToLoad) return;
          const params = new URLSearchParams({ limit: "50", cursor: cursorToLoad });
          const data = await apiFetch<{ deliveries: WebhookDelivery[]; nextCursor?: string | null }>(`/api/webhooks/deliveries?${params.toString()}`);
          setDeliveries((rows) => {
            const merged = [...rows, ...data.deliveries.filter((row) => !rows.some((item) => item.id === row.id))];
            deliveryLoadedCount.current = merged.length;
            return merged;
          });
          deliveryCursorRef.current = data.nextCursor ?? null;
          setCursor(data.nextCursor ?? null);
          return;
        }
        let cursorNext: string | null = null;
        let merged: WebhookDelivery[] = [];
        do {
          const params = new URLSearchParams({ limit: "50" });
          if (cursorNext) params.set("cursor", cursorNext);
          const data = await apiFetch<{ deliveries: WebhookDelivery[]; nextCursor?: string | null }>(`/api/webhooks/deliveries?${params.toString()}`);
          merged = [...merged, ...data.deliveries.filter((row) => !merged.some((item) => item.id === row.id))];
          cursorNext = data.nextCursor ?? null;
        } while (cursorNext && merged.length < deliveryLoadedCount.current);
        deliveryLoadedCount.current = merged.length;
        setDeliveries(merged);
        deliveryCursorRef.current = cursorNext;
        setCursor(cursorNext);
      } catch {
        if (!next) setDeliveries([]);
      } finally {
        setBusy(false);
      }
    });
  }
  useEffect(() => { void load(); }, []);
  const sentinel = useInfiniteScroll(Boolean(phone && cursor), () => { if (deliveryCursorRef.current) void load(deliveryCursorRef.current); }, busy);
  return (
    <section className="card" id="settings-delivery">
      <h2>{strings.delivery}</h2>
      <div className="field"><label>Max attempts</label><input value={attempts} onChange={(e) => setAttempts(e.target.value)} /></div>
      <div className="field"><label>Retry delay (ms)</label><input value={retry} onChange={(e) => setRetry(e.target.value)} /></div>
      <div className="field"><label>Max age (ms)</label><input value={maxAge} onChange={(e) => setMaxAge(e.target.value)} /></div>
      <button type="button" onClick={() => void onSave({ webhookMaxAttempts: Number(attempts), webhookRetryMs: Number(retry), webhookMaxAgeMs: Number(maxAge) })}>{strings.save}</button>
      <h3>Delivery log</h3>
      {deliveries.length === 0 ? <p className="muted">No deliveries yet.</p> : phone ? (
        <div className="delivery-cards">
          {deliveries.map((row) => (
            <article key={row.id} className="delivery-card">
              <strong>{row.targetName}</strong>
              <span>{row.event}</span>
              <span>{row.status}</span>
              <span className="muted">{row.attemptCount} attempts</span>
            </article>
          ))}
        </div>
      ) : (
        <table className="data-table delivery-table">
          <thead><tr><th>Target</th><th>Event</th><th>Status</th><th>Attempts</th></tr></thead>
          <tbody>
            {deliveries.map((row) => (
              <tr key={row.id}><td>{row.targetName}</td><td>{row.event}</td><td>{row.status}</td><td>{row.attemptCount}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {cursor && (phone ? <div ref={sentinel} className="infinite-sentinel" /> : (
        <div className="load-more-row"><button type="button" className="secondary" disabled={busy} onClick={() => void load(deliveryCursorRef.current)}>{strings.loadMore}</button></div>
      ))}
      <button type="button" className="secondary" onClick={() => void apiFetch("/api/webhooks/deliveries/replay-failed", { method: "POST" })}>Replay failed</button>
    </section>
  );
}

function HooksSection() {
  const [hooks, setHooks] = useState<NoteHookRecord[]>([]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [labels, setLabels] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      const data = await apiFetch<{ hooks: NoteHookRecord[] }>("/api/hooks");
      setHooks(data.hooks);
    } catch (err) {
      setError(errorMessage(err, "Failed to load hooks"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <section className="card firehose-panel" id="settings-hooks">
      <h2>{strings.globalHooks}</h2>
      {error && <div className="error-banner">{error}<button type="button" className="secondary sm" onClick={() => void load()}>{strings.retry}</button></div>}
      {loading ? <div className="skeleton-row" /> : hooks.length === 0 ? <p className="empty-state">{strings.noHooks}</p> : (
        <ul className="plain-list">
          {hooks.map((hook) => (
            <li key={hook.id} className="row space-between">
              <span>{hook.name} · {hook.url}</span>
              <span>
                <button type="button" className="secondary sm" onClick={() => void apiFetch(`/api/hooks/${hook.id}/test`, { method: "POST", body: "{}" })}>Test</button>
                <button type="button" className="danger sm" onClick={() => {
                  if (!window.confirm(`Delete global hook ${hook.name}? Board stops sending events to ${hook.url} and cancels its queued deliveries. Delivery history for this hook stays.`)) return;
                  void versionedFetch(`/api/hooks/${hook.id}`, hook.version, { method: "DELETE" }).then(load).catch((err) => {
                    if (isVersionConflict(err)) {
                      void load();
                      setError(CHANGED_ELSEWHERE_RELOADED);
                      return;
                    }
                    setError(errorMessage(err, "Delete failed"));
                  });
                }}>Delete</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void apiFetch("/api/hooks", { method: "POST", body: JSON.stringify({ name, url, webhookLabels: labels.split(",").map((item) => item.trim()).filter(Boolean), generateSigningSecret: true }) })
            .then(() => { setName(""); setUrl(""); setLabels(""); return load(); })
            .catch((err) => setError(errorMessage(err, "Failed to create hook")));
        }}
      >
        <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} required /></div>
        <div className="field"><label>URL</label><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required /></div>
        <div className="field"><label htmlFor="hook-label-filters">Label filters</label><input id="hook-label-filters" value={labels} onChange={(e) => setLabels(e.target.value)} /></div>
        <p className="muted">A hook with no filters receives every event in this Space.</p>
        <button type="submit">Add hook</button>
      </form>
    </section>
  );
}

function AuditSection({ spaces, phone }: { spaces: SpaceRecord[]; phone?: boolean }) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [entity, setEntity] = useState("");
  const [space, setSpace] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [cursor, setCursor] = useState<string | null>(null);

  async function load(nextCursor?: string | null) {
    setLoading(!nextCursor);
    setError("");
    const params = new URLSearchParams();
    if (actor) params.set("actor", actor);
    if (action) params.set("action", action);
    if (entity) params.set("entity", entity);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (nextCursor) params.set("cursor", nextCursor);
    params.set("limit", "50");
    try {
      const headers = space ? { "X-Open-MCP-Space": space } : undefined;
      const data = await optionalFetch<{ audit?: AuditRow[]; rows?: AuditRow[]; items?: AuditRow[]; nextCursor?: string | null }>(`/api/audit?${params.toString()}`, { headers });
      if (!data) {
        if (!nextCursor) setRows([]);
        setCursor(null);
        return;
      }
      const page = parseAuditRows(data);
      setRows((current) => nextCursor ? [...current, ...page.filter((row) => !current.some((item) => item.id === row.id))] : page);
      setCursor(data.nextCursor ?? null);
    } catch (err) {
      setError(errorMessage(err, "Failed to load audit log"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);
  const sentinel = useInfiniteScroll(Boolean(phone && cursor), () => { if (cursor) void load(cursor); }, loading);

  return (
    <section className="card" id="settings-audit">
      <h2>{strings.auditLog}</h2>
      <div className="row">
        <select value={space} onChange={(e) => setSpace(e.target.value)} aria-label="Audit Space filter">
          <option value="">Every scope</option>
          <option value="board">Board</option>
          {spaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <input value={actor} onChange={(e) => setActor(e.target.value)} placeholder="Actor" aria-label="Actor filter" />
        <input value={action} onChange={(e) => setAction(e.target.value)} placeholder="Action" aria-label="Action filter" />
        <input value={entity} onChange={(e) => setEntity(e.target.value)} placeholder="Entity" aria-label="Entity filter" />
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
        <button type="button" className="secondary sm" onClick={() => void load()}>Filter</button>
      </div>
      {error && <div className="error-banner">{error}<button type="button" className="secondary sm" onClick={() => void load()}>{strings.retry}</button></div>}
      {loading && rows.length === 0 ? <div className="skeleton-row" /> : rows.length === 0 ? <p className="empty-state">{strings.noAudit}</p> : (
        <>
          {phone && (
            <div className="audit-cards">
              {rows.map((row) => (
                <article key={row.id} className="audit-card">
                  <strong>{row.action}</strong>
                  <span>{row.actorLabel || row.actor_label || "—"}</span>
                  <span className="muted">{row.entityType || row.entity_type || "—"}</span>
                  <span>{row.summary}</span>
                  <span className="muted">{new Date(row.at).toLocaleString()}</span>
                </article>
              ))}
            </div>
          )}
          <table className={`data-table ${phone ? "audit-table-phone" : ""}`}>
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Summary</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{new Date(row.at).toLocaleString()}</td>
                  <td>{row.actorLabel || row.actor_label || "—"}</td>
                  <td>{row.action}</td>
                  <td>{row.entityType || row.entity_type || "—"}</td>
                  <td>{row.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {cursor && (phone ? (
        <>
          <div ref={sentinel} className="infinite-sentinel" data-testid="audit-sentinel" />
          <div className="load-more-row"><button type="button" className="secondary" disabled={loading} onClick={() => void load(cursor)}>Next</button></div>
        </>
      ) : (
        <div className="load-more-row"><button type="button" className="secondary" disabled={loading} onClick={() => void load(cursor)}>Next</button></div>
      ))}
    </section>
  );
}

interface RestorePreview {
  path?: string;
  warning?: string;
  inactiveKeys?: boolean;
  heldDeliveries?: number;
  counts?: Record<string, number>;
  restoreBlocked?: string;
  stayRevoked?: Array<{ id: string; label: string; prefix: string }>;
  becomeActive?: Array<{ id: string; label: string; prefix: string }>;
}

const backupRetentionDraft = { scheduled: "14", manual: "14", preRestore: "7", dirty: false };

function BackupsSection({ phone }: { phone?: boolean }) {
  const [rows, setRows] = useState<BackupRow[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<{ id: string; preview: RestorePreview } | null>(null);
  const [keepKeysInactive, setKeepKeysInactive] = useState(true);
  const [intervalDraft, setIntervalDraft] = useState("daily");
  const [scheduledDraft, setScheduledDraftState] = useState(backupRetentionDraft.scheduled);
  const [manualDraft, setManualDraftState] = useState(backupRetentionDraft.manual);
  const [preRestoreDraft, setPreRestoreDraftState] = useState(backupRetentionDraft.preRestore);
  function setScheduledDraft(value: string) {
    backupRetentionDraft.scheduled = value;
    backupRetentionDraft.dirty = true;
    setScheduledDraftState(value);
  }
  function setManualDraft(value: string) {
    backupRetentionDraft.manual = value;
    backupRetentionDraft.dirty = true;
    setManualDraftState(value);
  }
  function setPreRestoreDraft(value: string) {
    backupRetentionDraft.preRestore = value;
    backupRetentionDraft.dirty = true;
    setPreRestoreDraftState(value);
  }

  const draftsReady = useRef(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await optionalFetch<{
        backups: BackupRow[];
        schedule?: { interval?: string; retention?: { scheduled?: number; manual?: number; pre_restore?: number } };
      }>("/api/backups");
      setRows(data?.backups ?? []);
      if (!draftsReady.current) {
        if (data?.schedule?.interval) setIntervalDraft(data.schedule.interval);
        if (!backupRetentionDraft.dirty && data?.schedule?.retention?.scheduled) setScheduledDraft(String(data.schedule.retention.scheduled));
        if (!backupRetentionDraft.dirty && data?.schedule?.retention?.manual) setManualDraft(String(data.schedule.retention.manual));
        if (!backupRetentionDraft.dirty && data?.schedule?.retention?.pre_restore) setPreRestoreDraft(String(data.schedule.retention.pre_restore));
        draftsReady.current = true;
      }
    } catch (err) {
      setError(errorMessage(err, strings.backupFailed));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function downloadBackup(id: string, filename: string) {
    const res = await fetch(`/api/backups/${id}/download`, { credentials: "same-origin" });
    if (!res.ok) throw new Error("Download failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="card" id="settings-backups">
      <h2>{strings.backups}</h2>
      {error && <div className="error-banner">{strings.backupFailed} {error}<button type="button" className="secondary sm" onClick={() => void load()}>{strings.retry}</button></div>}
      {notice && <div className="success-banner">{notice}</div>}
      <div className="row">
        <label>Interval
          <select value={intervalDraft} onChange={(e) => setIntervalDraft(e.target.value)}>
            <option value="off">Off</option>
            <option value="hourly">Hourly</option>
            <option value="daily">Daily</option>
          </select>
        </label>
        <label>Keep scheduled<input id="keep-scheduled" inputMode="numeric" value={scheduledDraft} onChange={(e) => setScheduledDraft(e.target.value)} /></label>
        <label>Keep manual<input id="keep-manual" inputMode="numeric" value={manualDraft} onChange={(e) => setManualDraft(e.target.value)} /></label>
        <label>Keep pre-restore<input id="keep-pre-restore" inputMode="numeric" value={preRestoreDraft} onChange={(e) => setPreRestoreDraft(e.target.value)} /></label>
        <button type="button" className="secondary" onClick={() => {
          const scheduled = Number((document.getElementById("keep-scheduled") as HTMLInputElement | null)?.value || scheduledDraft);
          const manual = Number((document.getElementById("keep-manual") as HTMLInputElement | null)?.value || manualDraft);
          const preRestore = Number((document.getElementById("keep-pre-restore") as HTMLInputElement | null)?.value || preRestoreDraft);
          void (async () => {
            const listed = await apiFetch<{ schedule?: { retention?: { scheduled?: number; manual?: number; pre_restore?: number } } }>("/api/backups");
            const saved = listed.schedule?.retention ?? { scheduled: 14, manual: 14, pre_restore: 7 };
            const lowered = scheduled < (saved.scheduled ?? 14)
              || manual < (saved.manual ?? 14)
              || preRestore < (saved.pre_restore ?? 7);
            if (lowered && !window.confirm("Reduce backup retention? Older backups beyond the new counts will be deleted.")) return;
            await apiFetch("/api/settings", {
              method: "PATCH",
              body: JSON.stringify({
                backupInterval: intervalDraft,
                backupRetention: { scheduled, manual, pre_restore: preRestore },
                confirmRetention: lowered,
              }),
            });
            setNotice("Backup schedule saved.");
            backupRetentionDraft.dirty = false;
            draftsReady.current = false;
            await load();
          })().catch((err) => setError(errorMessage(err, "Could not save schedule")));
        }}>Save schedule</button>
      </div>
      {loading ? <div className="skeleton-row" /> : rows.length === 0 ? <p className="empty-state">{strings.noBackups}</p> : phone ? (
        <div className="backup-cards backup-cards-after-schedule">
          {rows.map((row) => {
            const name = row.filename || row.fileName || row.file_name || row.id;
            return (
              <article key={row.id} className="backup-card">
                <strong>{name}</strong>
                <span>{row.status}{row.error ? ` · ${row.error}` : ""}</span>
                <span className="muted">{row.reason || "—"}</span>
                <span className="muted">{row.createdAt || row.created_at || "—"}</span>
                <div className="backup-card-actions">
                  <button type="button" className="secondary" onClick={() => void downloadBackup(row.id, backupDownloadName(name)).catch((err) => setError(errorMessage(err, "Download failed")))}>Download</button>
                  <button type="button" className="secondary" onClick={() => {
                    void apiFetch<{ preview: RestorePreview }>(`/api/backups/${row.id}/restore?dry_run=1`, { method: "POST", body: "{}" })
                      .then((result) => setPreview({ id: row.id, preview: result.preview }))
                      .catch((err) => setError(errorMessage(err, "Preview failed")));
                  }}>Restore</button>
                  <button type="button" className="danger" onClick={() => {
                    if (!window.confirm(`Delete backup ${name}?`)) return;
                    void apiFetch(`/api/backups/${row.id}?confirm=1`, { method: "DELETE" }).then(load).catch((err) => setError(errorMessage(err, "Delete failed")));
                  }}>Delete</button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>File</th><th>Status</th><th>Reason</th><th>Created</th><th /></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.filename || row.fileName || row.file_name || row.id}</td>
                  <td>{row.status}{row.error ? ` · ${row.error}` : ""}</td>
                  <td>{row.reason || "—"}</td>
                  <td>{row.createdAt || row.created_at || "—"}</td>
                  <td>
                    <button type="button" className="secondary sm" onClick={() => void downloadBackup(row.id, backupDownloadName(row.filename || row.fileName || row.file_name || row.id)).catch((err) => setError(errorMessage(err, "Download failed")))}>Download</button>
                    <button type="button" className="secondary sm" onClick={() => {
                      void apiFetch<{ preview: RestorePreview }>(`/api/backups/${row.id}/restore?dry_run=1`, { method: "POST", body: "{}" })
                        .then((result) => setPreview({ id: row.id, preview: result.preview }))
                        .catch((err) => setError(errorMessage(err, "Preview failed")));
                    }}>Restore</button>
                    <button type="button" className="danger sm" onClick={() => {
                      if (!window.confirm(`Delete backup ${row.filename || row.fileName || row.file_name || row.id}?`)) return;
                      void apiFetch(`/api/backups/${row.id}?confirm=1`, { method: "DELETE" }).then(load).catch((err) => setError(errorMessage(err, "Delete failed")));
                    }}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {preview && (
        <div className="card">
          <h3>Restore preview</h3>
          {preview.preview.path && <p>Path: {preview.preview.path}</p>}
          {preview.preview.warning && <p>{preview.preview.warning}</p>}
          {preview.preview.restoreBlocked && <div className="error-banner">{preview.preview.restoreBlocked}</div>}
          <p>Held deliveries: {preview.preview.heldDeliveries ?? 0}</p>
          <p>Records: {preview.preview.counts?.board_notes ?? 0}</p>
          <p>Stay revoked: {(preview.preview.stayRevoked ?? []).map((key) => key.label || key.id).join(", ") || "none"}</p>
          <p>Become active: {(preview.preview.becomeActive ?? []).map((key) => key.label || key.id).join(", ") || "none"}</p>
          {preview.preview.inactiveKeys && (
            <label><input type="checkbox" checked={keepKeysInactive} onChange={(e) => setKeepKeysInactive(e.target.checked)} /> Keep restored keys inactive</label>
          )}
          <button type="button" onClick={() => {
            void apiFetch(`/api/backups/${preview.id}/restore`, { method: "POST", body: JSON.stringify({ confirm: true, keepKeysInactive }) })
              .then(() => { setPreview(null); setNotice("Restore complete."); return load(); })
              .catch((err) => setError(errorMessage(err, "Restore failed")));
          }}>Confirm restore</button>
          <button type="button" className="secondary" onClick={() => setPreview(null)}>Cancel</button>
        </div>
      )}
      <button type="button" onClick={() => void apiFetch("/api/backups", { method: "POST", body: "{}" }).then(() => { setNotice("Backup created."); return load(); }).catch((err) => setError(errorMessage(err, strings.backupFailed)))}>Back up now</button>
      <label>Upload backup
        <input type="file" accept="application/json,.json" onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const form = new FormData();
          form.append("file", file);
          void fetch("/api/backups/upload", { method: "POST", body: form, credentials: "same-origin" })
            .then(async (res) => {
              const body = await res.json() as { error?: string; backup?: { id: string }; preview?: RestorePreview };
              if (!res.ok) throw new Error(body.error || "Upload failed");
              if (body.backup && body.preview) setPreview({ id: body.backup.id, preview: body.preview });
              await load();
            })
            .catch((err) => setError(errorMessage(err, "Upload failed")));
        }} />
      </label>
    </section>
  );
}

function DangerSection({ spaces }: { spaces: SpaceRecord[] }) {
  const [scope, setScope] = useState<"space" | "board">("space");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [applied, setApplied] = useState<Record<string, unknown> | null>(null);
  const current = spaces.find((space) => space.id === getApiSpaceId() || space.slug === getApiSpaceId()) ?? spaces[0];
  const expected = scope === "board" ? strings.typedReset : (current?.name ?? "");

  async function downloadExport() {
    setError("");
    const headers = new Headers();
    if (scope === "space") headers.set("X-Open-MCP-Space", getApiSpaceId());
    const res = await fetch(`/api/board/export?scope=${scope}`, { credentials: "same-origin", headers });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error || "Export failed");
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = scope === "board" ? `board-export-${stamp}.json` : `space-${current?.slug || "export"}-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="card danger-zone" id="settings-danger">
      <h2>{strings.dangerZone}</h2>
      <div className="row">
        <button type="button" className="secondary" onClick={() => void downloadExport().catch((err) => setError(errorMessage(err, "Export failed")))}>{strings.exportBoard}</button>
        <label className="secondary">
          {strings.importBoard}
          <input type="file" accept="application/json" onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            void file.text().then((text) => {
              setImportText(text);
              setApplied(null);
              return apiFetch<Record<string, unknown>>("/api/board/import?dry_run=1", { method: "POST", body: text, headers: { "Content-Type": "application/json" } });
            }).then((result) => setPreview(result)).catch((err) => setError(errorMessage(err, "Import preview failed")));
          }} />
        </label>
      </div>
      {preview && (
        <div>
          <h3>Import preview</h3>
          <p>Creates: {String(preview.creates ?? preview.imported ?? 0)}</p>
          <p>Updates: {String(preview.updates ?? preview.updated ?? 0)}</p>
          <p>Skips: {String(preview.skips ?? preview.skipped ?? 0)}</p>
          <p>Conflicts: {Array.isArray(preview.conflicts) ? preview.conflicts.length : String(preview.conflicts ?? 0)}</p>
          {Array.isArray(preview.errors) && preview.errors.length > 0 && <div className="error-banner">{preview.errors.map(String).join(" ")}</div>}
          <button type="button" onClick={() => {
            void apiFetch<Record<string, unknown>>("/api/board/import", { method: "POST", body: importText, headers: { "Content-Type": "application/json" } })
              .then((result) => { setApplied(result); setPreview(null); })
              .catch((err) => setError(errorMessage(err, "Import failed")));
          }}>Apply import</button>
        </div>
      )}
      {applied && <div className="success-banner">Import applied. Imported {String(applied.imported ?? 0)}, updated {String(applied.updated ?? 0)}, skipped {String(applied.skipped ?? 0)}.</div>}
      <div className="field">
        <label>Reset scope</label>
        <select value={scope} onChange={(e) => setScope(e.target.value as "space" | "board")}>
          <option value="space">Current Space</option>
          <option value="board">Whole Board</option>
        </select>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}
      <p>{scope === "board"
        ? "Reset Board? Type RESET to confirm. Board saves an encrypted backup first, then deletes every Space's records, members, groups, projects, labels, hooks, and API keys. Keys that were already revoked stay revoked. Active keys can be recovered by restoring that backup. The admin password, sessions, and environment settings stay."
        : `Reset Space ${current?.name ?? ""}? Type ${current?.name ?? ""} to confirm. Board saves an encrypted backup of this Space first, then deletes its records, members, groups, projects, labels, hooks, and API keys. Keys that were already revoked stay revoked. Active keys can be recovered by restoring that backup. Other Spaces stay. A Board audit entry remains.`}</p>
      <div className="field">
        <label htmlFor="reset-confirm">Type {expected} to confirm</label>
        <input id="reset-confirm" type="text" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </div>
      <button
        type="button"
        className="danger"
        disabled={typed !== expected}
        onClick={() => {
          setError("");
          const request = scope === "board"
            ? fetch("/api/board/reset", {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ scope, confirm: typed }),
            }).then(async (res) => {
              const body = await res.json().catch(() => ({})) as { error?: string };
              if (!res.ok) throw new Error(body.error || "Reset failed");
            })
            : apiFetch("/api/board/reset", { method: "POST", body: JSON.stringify({ scope, confirm: typed }) });
          void request
            .then(() => {
              setNotice(scope === "board" ? "Board reset complete." : "Space reset complete.");
              window.location.hash = scope === "board" ? "#/first-run" : "#/work";
              window.location.reload();
            })
            .catch((err) => setError(errorMessage(err, "Reset failed")));
        }}
      >
        {strings.reset}
      </button>
    </section>
  );
}
