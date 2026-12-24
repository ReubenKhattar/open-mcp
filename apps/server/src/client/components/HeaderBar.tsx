import type { RefObject } from "react";
import { Menu, Plus, Search } from "lucide-react";
import type { DirectoryMember } from "../api";
import type { ThemePreference } from "../lib/theme";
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
  live,
  theme,
  authRequired,
  members,
  actingAsId,
  onActingAs,
  onSearch,
  onNewRecord,
  onOpenMobileNav,
  onLogout,
  onTheme,
  searchInputRef,
}: {
  appTitle: string;
  view: ViewId;
  search: string;
  healthy: boolean;
  live: boolean;
  theme: ThemePreference;
  authRequired: boolean;
  members: DirectoryMember[];
  actingAsId: string;
  onActingAs: (id: string) => void;
  onSearch: (value: string) => void;
  onNewRecord: () => void;
  onOpenMobileNav: () => void;
  onLogout: () => void;
  onTheme: (theme: ThemePreference) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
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
          ref={searchInputRef}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search records, projects, groups, tags…"
          aria-label="Global search"
        />
        <span className="search-hint" aria-hidden="true">/</span>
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
        <label className="theme-select">
          <span>Theme</span>
          <select
            value={theme}
            onChange={(e) => onTheme(e.target.value as ThemePreference)}
            aria-label="Theme"
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">System</option>
          </select>
        </label>
        <span className={`health-chip ${healthy ? "" : "down"}`}>
          <span className="status-dot" />
          {healthy ? "Healthy" : "Offline"}
        </span>
        <span className={`live-chip ${live ? "" : "offline"}`} title={live ? "Live updates connected" : "Live updates reconnecting"}>
          <span className="status-dot" />
          Live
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
