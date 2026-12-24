import { Menu, Plus, Search } from "lucide-react";
import type { DirectoryMember } from "../api";
import type { ViewId } from "./Sidebar";

const LABELS: Record<ViewId, string> = {
  board: "Board",
  queue: "Queue / Handoffs",
  assigned: "Assigned to Me",
  opened: "Opened by Me",
  unassigned: "Unassigned",
  mygroups: "My Groups' Work",
  directory: "Directory",
  groups: "Groups & Projects",
  keys: "API Keys & Connect",
  webhooks: "Directory",
  setup: "Setup",
};

export function HeaderBar({
  appTitle,
  view,
  search,
  healthy,
  authRequired,
  members,
  actingAsId,
  onActingAs,
  onSearch,
  onNewRecord,
  onOpenMobileNav,
  onLogout,
}: {
  appTitle: string;
  view: ViewId;
  search: string;
  healthy: boolean;
  authRequired: boolean;
  members: DirectoryMember[];
  actingAsId: string;
  onActingAs: (id: string) => void;
  onSearch: (value: string) => void;
  onNewRecord: () => void;
  onOpenMobileNav: () => void;
  onLogout: () => void;
}) {
  return (
    <header className="topbar">
      <button type="button" className="icon-btn mobile-only" onClick={onOpenMobileNav} aria-label="Open navigation">
        <Menu size={16} />
      </button>
      <div className="breadcrumb">
        <span>{appTitle}</span>
        <span>/</span>
        <strong>{LABELS[view]}</strong>
      </div>
      <div className="global-search">
        <Search size={14} />
        <input
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search records, projects, groups, tags…"
          aria-label="Global search"
        />
      </div>
      <div className="topbar-actions">
        <label className="acting-as">
          <span>Acting as</span>
          <select value={actingAsId} onChange={(e) => onActingAs(e.target.value)} aria-label="Acting as">
            <option value="">Select me</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>{member.name}</option>
            ))}
          </select>
        </label>
        <span className={`health-chip ${healthy ? "" : "down"}`}>
          <span className="status-dot" />
          {healthy ? "Healthy" : "Offline"}
        </span>
        <button type="button" onClick={onNewRecord}>
          <Plus size={14} />
          New Record
        </button>
        {authRequired && (
          <button type="button" className="secondary sm" onClick={onLogout}>
            Sign Out
          </button>
        )}
      </div>
    </header>
  );
}
