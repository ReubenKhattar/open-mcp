import { useEffect, useState } from "react";
import { apiFetch } from "../api";

interface BackupRecord {
  id: string;
  createdAt: string;
  reason: string;
  scope: string;
  size: number;
  protected: boolean;
  status: string;
  error: string;
  mirrorWarning: string;
}

interface BackupList {
  backups: BackupRecord[];
  schedule: {
    interval: "off" | "hourly" | "daily";
    retention: { scheduled: number; manual: number; pre_restore: number };
  };
  lastFailure: { at: string; error: string } | null;
  mirror: { configured: boolean; warning: string };
  hookKeyReady: boolean;
  hookKeyNotice: string;
}

interface PreviewKey {
  id: string;
  label: string;
  prefix: string;
}

interface RestorePreview {
  path: string;
  warning: string;
  inactiveKeys: boolean;
  stayRevoked?: PreviewKey[];
  becomeActive?: PreviewKey[];
  heldDeliveries?: number;
  counts?: Record<string, number>;
  schemaCompatible?: boolean;
  restoreBlocked?: string;
}

function parseKeep(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) return null;
  return parsed;
}

export function BackupsPanel() {
  const [data, setData] = useState<BackupList | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ id: string; preview: RestorePreview } | null>(null);
  const [keepKeysInactive, setKeepKeysInactive] = useState(true);
  const [intervalDraft, setIntervalDraft] = useState<BackupList["schedule"]["interval"]>("daily");
  const [scheduledDraft, setScheduledDraft] = useState("14");
  const [manualDraft, setManualDraft] = useState("14");
  const [preRestoreDraft, setPreRestoreDraft] = useState("7");

  async function load() {
    const listed = await apiFetch<BackupList>("/api/backups");
    setData(listed);
    setIntervalDraft(listed.schedule.interval);
    setScheduledDraft(String(listed.schedule.retention.scheduled));
    setManualDraft(String(listed.schedule.retention.manual));
    setPreRestoreDraft(String(listed.schedule.retention.pre_restore));
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Failed to load backups"));
  }, []);

  async function download(id: string, filename: string) {
    const res = await fetch(`/api/backups/${id}/download`, {
      headers: { "X-Open-MCP-Space": "spc_default" },
    });
    if (!res.ok) throw new Error("Download failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename || `${id}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function saveSchedule() {
    if (!data) return;
    const scheduled = parseKeep(scheduledDraft);
    const manual = parseKeep(manualDraft);
    const pre_restore = parseKeep(preRestoreDraft);
    if (scheduled == null || manual == null || pre_restore == null) {
      setError("Retention must be an integer from 1 to 3650.");
      return;
    }
    const reduced =
      scheduled < data.schedule.retention.scheduled
      || manual < data.schedule.retention.manual
      || pre_restore < data.schedule.retention.pre_restore;
    if (reduced && !window.confirm("Reduce backup retention? Older backups beyond the new counts will be deleted.")) {
      return;
    }
    setError("");
    await apiFetch("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({
        backupInterval: intervalDraft,
        backupRetention: { scheduled, manual, pre_restore },
        confirmRetention: reduced,
      }),
    });
    await load();
    setNotice("Backup schedule saved.");
  }

  return (
    <div className="card backups-panel">
      <h2>Backups</h2>
      <p className="muted">
        Encrypted full snapshots. Store <code>OPEN_MCP_HOOK_KEY</code> separately from the backups, for example in a password manager.
        Scheduled and manual backups keep the newest retention count. Pre-reset, pre-delete, and pre-migration backups stay until you delete them.
        Take an on-demand backup with <code>pnpm run backup</code> or Back up now.
      </p>
      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}
      {data && !data.hookKeyReady && <div className="error-banner">Set OPEN_MCP_HOOK_KEY before backing up.</div>}
      {data?.lastFailure && (
        <div className="error-banner">Backup failed at {data.lastFailure.at}: {data.lastFailure.error}</div>
      )}
      {data?.mirror.warning && <div className="error-banner">{data.mirror.warning}</div>}
      {data && (
        <>
          <div className="row backups-schedule">
            <label>
              Interval
              <select value={intervalDraft} onChange={(e) => setIntervalDraft(e.target.value as BackupList["schedule"]["interval"])}>
                <option value="off">Off</option>
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
              </select>
            </label>
            <label>
              Keep scheduled
              <input inputMode="numeric" value={scheduledDraft} onChange={(e) => setScheduledDraft(e.target.value)} />
            </label>
            <label>
              Keep manual
              <input inputMode="numeric" value={manualDraft} onChange={(e) => setManualDraft(e.target.value)} />
            </label>
            <label>
              Keep pre-restore
              <input inputMode="numeric" value={preRestoreDraft} onChange={(e) => setPreRestoreDraft(e.target.value)} />
            </label>
            <button type="button" onClick={() => void saveSchedule().catch((err) => setError(err instanceof Error ? err.message : "Failed to save schedule"))}>
              Save schedule
            </button>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button
              type="button"
              onClick={() => {
                setError("");
                void apiFetch("/api/backups", { method: "POST", body: "{}" })
                  .then(() => load())
                  .then(() => setNotice("Backup created."))
                  .catch((err) => setError(err instanceof Error ? err.message : "Backup failed"));
              }}
            >
              Back up now
            </button>
            <label>
              Upload backup
              <input
                type="file"
                accept="application/json,.json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const form = new FormData();
                  form.append("file", file);
                  setError("");
                  void fetch("/api/backups/upload", { method: "POST", body: form })
                    .then(async (res) => {
                      const body = await res.json() as { error?: string; backup?: { id: string }; preview?: RestorePreview };
                      if (!res.ok) throw new Error(body.error || "Upload failed");
                      if (body.backup && body.preview) setPreview({ id: body.backup.id, preview: body.preview });
                      await load();
                    })
                    .catch((err) => setError(err instanceof Error ? err.message : "Upload failed"));
                }}
              />
            </label>
          </div>
          <div className="backups-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Scope</th>
                  <th>Reason</th>
                  <th>Size</th>
                  <th>Protected</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {data.backups.map((backup) => (
                  <tr key={backup.id}>
                    <td>{backup.createdAt}</td>
                    <td>{backup.scope}</td>
                    <td>{backup.status === "failed" ? `failed: ${backup.error}` : backup.reason}</td>
                    <td>{backup.size}</td>
                    <td>{backup.protected ? "yes" : "no"}</td>
                    <td>
                      {backup.status === "ok" && (
                        <>
                          <button type="button" className="secondary sm" onClick={() => void download(backup.id, `${backup.id}.json`).catch((err) => setError(err instanceof Error ? err.message : "Download failed"))}>Download</button>
                          <button
                            type="button"
                            className="secondary sm"
                            onClick={() => {
                              void apiFetch<{ preview: RestorePreview }>(`/api/backups/${backup.id}/restore?dry_run=1`, { method: "POST", body: "{}" })
                                .then((result) => setPreview({ id: backup.id, preview: result.preview }))
                                .catch((err) => setError(err instanceof Error ? err.message : "Preview failed"));
                            }}
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            className="secondary sm"
                            onClick={() => {
                              const message = backup.protected
                                ? `Delete protected backup from ${backup.createdAt}? Restore will no longer be able to use this file.`
                                : `Delete backup from ${backup.createdAt}?`;
                              if (!window.confirm(message)) return;
                              void apiFetch(`/api/backups/${backup.id}?confirm=1`, { method: "DELETE" })
                                .then(() => load())
                                .catch((err) => setError(err instanceof Error ? err.message : "Delete failed"));
                            }}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {preview && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>Restore preview</h3>
          <p>Path: {preview.preview.path}</p>
          {preview.preview.warning && <p className="muted">{preview.preview.warning}</p>}
          {preview.preview.restoreBlocked && <p className="error-banner">{preview.preview.restoreBlocked}</p>}
          <p>Held deliveries: {preview.preview.heldDeliveries ?? 0}</p>
          <p>Records: {preview.preview.counts?.board_notes ?? 0}</p>
          <p>Stay revoked: {(preview.preview.stayRevoked ?? []).map((key) => `${key.label || key.id} (${key.prefix})`).join(", ") || "none"}</p>
          <p>Become active: {(preview.preview.becomeActive ?? []).map((key) => `${key.label || key.id} (${key.prefix})`).join(", ") || "none"}</p>
          {preview.preview.inactiveKeys && (
            <label className="row">
              <input type="checkbox" checked={keepKeysInactive} onChange={(e) => setKeepKeysInactive(e.target.checked)} />
              Keep restored keys inactive
            </label>
          )}
          <div className="row">
            <button
              type="button"
              disabled={preview.preview.schemaCompatible === false}
              onClick={() => {
                void apiFetch(`/api/backups/${preview.id}/restore`, {
                  method: "POST",
                  body: JSON.stringify({ confirm: true, keepKeysInactive }),
                })
                  .then(() => {
                    setPreview(null);
                    setNotice("Restore complete.");
                    return load();
                  })
                  .catch((err) => setError(err instanceof Error ? err.message : "Restore failed"));
              }}
            >
              Confirm restore
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const id = preview.id;
                setPreview(null);
                void apiFetch(`/api/backups/${id}/restore-cancel`, { method: "POST", body: "{}" }).catch(() => undefined);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
