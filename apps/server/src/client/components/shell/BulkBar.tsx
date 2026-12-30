import { useState } from "react";
import type { DirectoryMember } from "../../api";
import { strings } from "../../strings";

export function BulkBar({
  count,
  archived,
  members,
  onBulk,
  onClear,
}: {
  count: number;
  archived: boolean;
  members: DirectoryMember[];
  onBulk: (action: Record<string, unknown>) => Promise<void>;
  onClear: () => void;
}) {
  const [panel, setPanel] = useState<"assign" | "status" | "priority" | "label" | null>(null);
  const [label, setLabel] = useState("");
  if (count <= 0) return null;
  return (
    <div className="bulk-bar sticky-bulk" role="region" aria-label="Bulk actions">
      <strong>{strings.selectedCount(count)}</strong>
      <button type="button" className="secondary" onClick={() => setPanel(panel === "assign" ? null : "assign")}>Assign</button>
      <button type="button" className="secondary" onClick={() => setPanel(panel === "status" ? null : "status")}>Set status</button>
      <button type="button" className="secondary" onClick={() => setPanel(panel === "priority" ? null : "priority")}>Priority</button>
      <button type="button" className="secondary" onClick={() => setPanel(panel === "label" ? null : "label")}>Add label</button>
      {archived ? (
        <button type="button" className="secondary" onClick={() => void onBulk({ restore: true })}>Restore</button>
      ) : (
        <button type="button" className="secondary" onClick={() => void onBulk({ archive: true })}>Archive</button>
      )}
      <button type="button" className="secondary" onClick={onClear}>{strings.cancel}</button>
      {panel === "assign" && (
        <label className="bulk-panel">
          <span>Assign to</span>
          <select
            aria-label="Bulk assign to"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) void onBulk({ assignedToId: e.target.value });
            }}
          >
            <option value="">Choose a member</option>
            {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </label>
      )}
      {panel === "status" && (
        <label className="bulk-panel">
          <span>Status</span>
          <select
            aria-label="Bulk set status"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) void onBulk({ status: e.target.value });
            }}
          >
            <option value="">Choose a status</option>
            <option value="open">Open</option>
            <option value="claimed">Claimed</option>
            <option value="done">Done</option>
            <option value="blocked">Blocked</option>
          </select>
        </label>
      )}
      {panel === "priority" && (
        <label className="bulk-panel">
          <span>Priority</span>
          <select
            aria-label="Bulk set priority"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) void onBulk({ priority: e.target.value });
            }}
          >
            <option value="">Choose a priority</option>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="critical">Critical</option>
          </select>
        </label>
      )}
      {panel === "label" && (
        <form
          className="bulk-panel"
          onSubmit={(e) => {
            e.preventDefault();
            const value = label.trim();
            if (value) void onBulk({ addTag: value });
          }}
        >
          <label>
            <span>Label</span>
            <input
              aria-label="Bulk add label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </label>
          <button type="submit">Add</button>
        </form>
      )}
    </div>
  );
}
