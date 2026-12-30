import { strings } from "../../strings";

export function BulkBar({
  count,
  archived,
  onAssign,
  onStatus,
  onLabel,
  onArchive,
  onRestore,
  onClear,
}: {
  count: number;
  archived: boolean;
  onAssign: () => void;
  onStatus: () => void;
  onLabel: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onClear: () => void;
}) {
  if (count <= 0) return null;
  return (
    <div className="bulk-bar sticky-bulk" role="region" aria-label="Bulk actions">
      <strong>{strings.selectedCount(count)}</strong>
      <button type="button" className="secondary sm" onClick={onAssign}>Assign</button>
      <button type="button" className="secondary sm" onClick={onStatus}>Set status</button>
      <button type="button" className="secondary sm" onClick={onLabel}>Add label</button>
      {archived ? (
        <button type="button" className="secondary sm" onClick={onRestore}>Restore</button>
      ) : (
        <button type="button" className="secondary sm" onClick={onArchive}>Archive</button>
      )}
      <button type="button" className="secondary sm" onClick={onClear}>{strings.cancel}</button>
    </div>
  );
}
