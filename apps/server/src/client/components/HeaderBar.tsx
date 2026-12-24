import { Menu, Plus, Search } from "lucide-react";
import type { ViewId } from "./Sidebar";

const LABELS: Record<ViewId, string> = {
  board: "Board",
  queue: "Queue / Handoffs",
  groups: "Groups & Projects",
  keys: "API Keys & Connect",
  webhooks: "Webhooks",
  setup: "Setup",
};

export function HeaderBar({
  appTitle,
  view,
  search,
  healthy,
  authRequired,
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
