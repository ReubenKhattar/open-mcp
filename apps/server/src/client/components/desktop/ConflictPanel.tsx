import { useState } from "react";
import type { BoardNote } from "../../api";
import { strings } from "../../strings";

export function ConflictPanel({
  current,
  draftTitle,
  draftBody,
  onReload,
  onOverwrite,
}: {
  current: BoardNote;
  draftTitle: string;
  draftBody: string;
  onReload: () => void;
  onOverwrite: () => Promise<void>;
}) {
  const [diff, setDiff] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <div className="conflict-panel" role="alert">
      <strong>{strings.conflictTitle}</strong>
      <div className="row">
        <button
          type="button"
          className="secondary sm"
          onClick={() => {
            if (window.confirm(strings.reloadConfirm)) onReload();
          }}
        >
          {strings.reload}
        </button>
        <button type="button" className="secondary sm" onClick={() => setDiff((value) => !value)}>
          {strings.reviewDiff}
        </button>
        <button
          type="button"
          className="sm"
          disabled={busy}
          onClick={() => {
            if (!window.confirm(strings.overwriteConfirm)) return;
            setBusy(true);
            void onOverwrite().finally(() => setBusy(false));
          }}
        >
          {busy ? strings.working : strings.overwrite}
        </button>
      </div>
      {diff && (
        <div className="conflict-diff">
          <section>
            <h3>Current server text</h3>
            <p><strong>{current.title}</strong></p>
            <pre>{current.body}</pre>
          </section>
          <section>
            <h3>Your unsaved text</h3>
            <p><strong>{draftTitle}</strong></p>
            <pre>{draftBody}</pre>
          </section>
        </div>
      )}
    </div>
  );
}
