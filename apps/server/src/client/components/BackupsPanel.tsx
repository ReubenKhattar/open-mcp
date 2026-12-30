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

interface RestorePreview {
  path: string;
  warning: string;
  inactiveKeys: boolean;
}

export function BackupsPanel() {
  const [data, setData] = useState<BackupList | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ id: string; preview: RestorePreview } | null>(null);
  const [keepKeysInactive, setKeepKeysInactive] = useState(true);

  async function load() {
    const listed = await apiFetch<BackupList>("/api/backups");
    setData(listed);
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
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="card">
      <h2>Backups</h2>
      <p className="muted">
        Encrypted full snapshots. Store <code>OPEN_MCP_HOOK_KEY</code> separately from the backups, for example in a password manager.
        Scheduled and manual backups keep the newest retention count. Pre-reset, pre-delete, and pre-migration backups stay until you delete them.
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
          <div className="row">
            <label>
              Interval
              <select
                value={data.schedule.interval}
                onChange={(e) => {
                  const interval = e.target.value as BackupList["schedule"]["interval"];
                  void apiFetch("/api/settings", {
                    method: "PATCH",
                    body: JSON.stringify({ backupInterval: interval }),
                  })
                    .then(() => load())
                    .catch((err) => setError(err instanceof Error ? err.message : "Failed to save interval"));
                }}
              >
                <option value="off">Off</option>
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
              </select>
            </label>
            <label>
              Keep scheduled
              <input
                type="number"
                min={1}
                value={data.schedule.retention.scheduled}
                onChange={(e) => {
                  const scheduled = Number(e.target.value);
                  void apiFetch("/api/settings", {
                    method: "PATCH",
                    body: JSON.stringify({ backupRetention: { ...data.schedule.retention, scheduled } }),
                  }).then(() => load());
                }}
              />
            </label>
            <label>
              Keep manual
              <input
                type="number"
                min={1}
                value={data.schedule.retention.manual}
                onChange={(e) => {
                  const manual = Number(e.target.value);
                  void apiFetch("/api/settings", {
                    method: "PATCH",
                    body: JSON.stringify({ backupRetention: { ...data.schedule.retention, manual } }),
                  }).then(() => load());
                }}
              />
            </label>
            <label>
              Keep pre-restore
              <input
                type="number"
                min={1}
                value={data.schedule.retention.pre_restore}
                onChange={(e) => {
                  const pre_restore = Number(e.target.value);
                  void apiFetch("/api/settings", {
                    method: "PATCH",
                    body: JSON.stringify({ backupRetention: { ...data.schedule.retention, pre_restore } }),
                  }).then(() => load());
                }}
              />
            </label>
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
        </>
      )}
      {preview && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>Restore preview</h3>
          <p>Path: {preview.preview.path}</p>
          {preview.preview.warning && <p className="muted">{preview.preview.warning}</p>}
          {preview.preview.inactiveKeys && (
            <label className="row">
              <input type="checkbox" checked={keepKeysInactive} onChange={(e) => setKeepKeysInactive(e.target.checked)} />
              Keep restored keys inactive
            </label>
          )}
          <div className="row">
            <button
              type="button"
              onClick={() => {
                void apiFetch(`/api/backups/${preview.id}/restore`, {
                  method: "POST",
                  body: JSON.stringify({ keepKeysInactive }),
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
            <button type="button" className="secondary" onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
