import { useEffect, useState } from "react";
import { apiFetch, type ProjectRecord } from "../../api";
import { errorMessage, optionalFetch } from "../../lib/optional-api";
import { CHANGED_ELSEWHERE_RELOADED, isVersionConflict, versionedFetch } from "../../lib/versioned-fetch";
import { strings } from "../../strings";

interface LabelRecord {
  id?: string;
  name: string;
  version?: number;
}

export function ManagePanel({
  projects,
  onClose,
  onReload,
  embedded = false,
}: {
  projects: ProjectRecord[];
  onClose: () => void;
  onReload: () => Promise<void>;
  embedded?: boolean;
}) {
  const [labels, setLabels] = useState<LabelRecord[]>([]);
  const [projectName, setProjectName] = useState("");
  const [labelName, setLabelName] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function loadLabels() {
    setLoading(true);
    try {
      const data = await optionalFetch<{ labels: LabelRecord[] }>("/api/labels");
      setLabels(data?.labels ?? []);
    } catch (err) {
      setError(errorMessage(err, "Failed to load labels"));
    } finally {
      setLoading(false);
    }
  }

  async function refreshAfterConflict(err: unknown, fallback: string) {
    if (isVersionConflict(err)) {
      await onReload();
      await loadLabels();
      setError(CHANGED_ELSEWHERE_RELOADED);
      return;
    }
    setError(errorMessage(err, fallback));
  }

  useEffect(() => {
    void loadLabels();
  }, []);

  return (
    <div className="manage-panel card" role="dialog" aria-modal="true" aria-labelledby="manage-title">
      {!embedded && (
        <div className="row space-between">
          <h2 id="manage-title">{strings.manage}</h2>
          <button type="button" className="secondary sm" onClick={onClose}>Close</button>
        </div>
      )}
      {error && <div className="error-banner">{error}<button type="button" className="secondary sm" onClick={() => void loadLabels()}>{strings.retry}</button></div>}
      <h3>Projects</h3>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void apiFetch("/api/projects", { method: "POST", body: JSON.stringify({ name: projectName }) })
            .then(() => {
              setProjectName("");
              return onReload();
            })
            .catch((err) => setError(errorMessage(err, "Failed to create project")));
        }}
      >
        <input value={projectName} onChange={(e) => setProjectName(e.target.value)} aria-label="Project Name" placeholder="Project name" required />
        <button type="submit">Create Project</button>
      </form>
      <ul className="plain-list">
        {projects.map((project) => (
          <li key={project.id} className="row space-between">
            <span>{project.name}{project.archivedAt ? " (archived)" : ""}</span>
            {project.archivedAt ? (
              <button type="button" className="secondary sm" onClick={() => void versionedFetch(`/api/projects/${project.id}/restore`, project.version, { method: "POST" }).then(onReload).catch((err) => void refreshAfterConflict(err, "Restore failed"))}>{strings.restore}</button>
            ) : (
              <button
                type="button"
                className="secondary sm"
                onClick={() => {
                  if (!window.confirm(`Archive project ${project.name}? Records stay in the project and remain visible. New records cannot choose it until you restore it.`)) return;
                  void versionedFetch(`/api/projects/${project.id}/archive`, project.version, { method: "POST" }).then(onReload).catch((err) => void refreshAfterConflict(err, "Archive failed"));
                }}
              >
                {strings.archive}
              </button>
            )}
          </li>
        ))}
      </ul>
      <h3>Labels</h3>
      {loading ? <div className="skeleton-row" /> : labels.length === 0 ? <p className="muted">No labels yet.</p> : (
        <ul className="plain-list">
          {labels.map((label) => (
            <li key={label.name}>{label.name}</li>
          ))}
        </ul>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void apiFetch("/api/labels", { method: "POST", body: JSON.stringify({ name: labelName }) })
            .then(() => {
              setLabelName("");
              return loadLabels();
            })
            .catch((err) => setError(errorMessage(err, "Failed to create label")));
        }}
      >
        <input value={labelName} onChange={(e) => setLabelName(e.target.value)} aria-label="Label" placeholder="Label" />
        <button type="submit">Create label</button>
      </form>
    </div>
  );
}
