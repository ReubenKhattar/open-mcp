import type { DirectoryMember } from "../api";
import type { ThemePreference } from "../lib/theme";
import type { ViewId } from "./Sidebar";

const MORE_VIEWS: { id: ViewId; label: string }[] = [
  { id: "queue", label: "Queue / Handoffs" },
  { id: "opened", label: "Opened by Me" },
  { id: "unassigned", label: "Unassigned" },
  { id: "mygroups", label: "My Groups' Work" },
  { id: "keys", label: "API Keys & Connect" },
  { id: "setup", label: "Setup" },
];

export function MoreSheet({
  view,
  members,
  actingAsId,
  theme,
  authRequired,
  onSelect,
  onActingAs,
  onTheme,
  onLogout,
  onClose,
}: {
  view: ViewId;
  members: DirectoryMember[];
  actingAsId: string;
  theme: ThemePreference;
  authRequired: boolean;
  onSelect: (view: ViewId) => void;
  onActingAs: (id: string) => void;
  onTheme: (theme: ThemePreference) => void;
  onLogout: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="more-sheet" role="dialog" aria-labelledby="more-sheet-title">
        <div className="modal-head">
          <h2 id="more-sheet-title">More</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="more-sheet-body">
          {MORE_VIEWS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`more-sheet-item ${view === item.id ? "active" : ""}`}
              onClick={() => {
                onSelect(item.id);
                onClose();
              }}
            >
              {item.label}
            </button>
          ))}
          <label className="field">
            <span>Acting as</span>
            <select value={actingAsId} onChange={(e) => onActingAs(e.target.value)} aria-label="Acting as">
              <option value="">Select me</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>{member.name}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Theme</span>
            <select value={theme} onChange={(e) => onTheme(e.target.value as ThemePreference)} aria-label="Theme">
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">System</option>
            </select>
          </label>
          {authRequired && (
            <button type="button" className="secondary" onClick={onLogout}>Sign Out</button>
          )}
        </div>
      </div>
    </>
  );
}
