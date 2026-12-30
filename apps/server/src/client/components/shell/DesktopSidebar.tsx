import type { ReactNode } from "react";
import { ChevronsLeft, ChevronsRight, KeyRound, LayoutDashboard, Plus, Settings, Users } from "lucide-react";
import type { DirectoryMember } from "../../api";
import { strings } from "../../strings";
import type { AreaId } from "../../lib/routes";
import type { SpaceRecord } from "../../lib/space";
import type { ThemePreference } from "../../lib/theme";
import { SpaceSwitcher } from "./SpaceSwitcher";

const ITEMS: { id: AreaId; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "work", label: strings.work, icon: LayoutDashboard },
  { id: "members", label: strings.members, icon: Users },
  { id: "connect", label: strings.connect, icon: KeyRound },
  { id: "settings", label: strings.settings, icon: Settings },
];

export function DesktopSidebar({
  appTitle,
  area,
  collapsed,
  spaces,
  currentSpaceId,
  showSwitcher,
  actingAs,
  members = [],
  actingAsId = "",
  theme = "system",
  authRequired = false,
  onSelect,
  onNewRecord,
  onToggleCollapsed,
  onSwitchSpace,
  onAddSpace,
  onActingAs,
  onTheme,
  onLogout,
}: {
  appTitle: string;
  area: AreaId;
  collapsed: boolean;
  spaces: SpaceRecord[];
  currentSpaceId: string;
  showSwitcher: boolean;
  actingAs?: ReactNode;
  members?: DirectoryMember[];
  actingAsId?: string;
  theme?: ThemePreference;
  authRequired?: boolean;
  onSelect: (area: AreaId) => void;
  onNewRecord: () => void;
  onToggleCollapsed: () => void;
  onSwitchSpace: (id: string) => void;
  onAddSpace: () => void;
  onActingAs?: (id: string) => void;
  onTheme?: (theme: ThemePreference) => void;
  onLogout?: () => void;
}) {
  return (
    <aside className={`sidebar desktop-sidebar ${collapsed ? "collapsed" : ""}`}>
      <div className="sidebar-brand">
        <div className="brand-copy">
          <strong>{appTitle}</strong>
          <span>Board</span>
        </div>
      </div>
      {showSwitcher && (
        <SpaceSwitcher
          spaces={spaces}
          currentSpaceId={currentSpaceId}
          onSwitch={onSwitchSpace}
          onAddSpace={onAddSpace}
        />
      )}
      <nav className="nav-list" aria-label="Primary">
        {ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${area === item.id ? "active" : ""}`}
              onClick={() => onSelect(item.id)}
              title={item.label}
              aria-current={area === item.id ? "page" : undefined}
            >
              <Icon size={17} />
              <span className="nav-label">{item.label}</span>
            </button>
          );
        })}
      </nav>
      <button type="button" className="sidebar-new" onClick={onNewRecord}>
        <Plus size={16} />
        <span className="nav-label">{strings.newRecord}</span>
      </button>
      {actingAs ?? (
        <label className="sidebar-acting">
          <span className="nav-label">{strings.actingAs}</span>
          <select
            value={actingAsId}
            onChange={(e) => onActingAs?.(e.target.value)}
            aria-label={strings.actingAs}
          >
            <option value="">Select me</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>{member.name}</option>
            ))}
          </select>
        </label>
      )}
      <label className="sidebar-theme">
        <span className="nav-label">{strings.theme}</span>
        <select
          value={theme}
          onChange={(e) => onTheme?.(e.target.value as ThemePreference)}
          aria-label={strings.theme}
        >
          <option value="light">Light</option>
          <option value="dark">Dark</option>
          <option value="system">System</option>
        </select>
      </label>
      {authRequired && (
        <button type="button" className="nav-item sidebar-signout" onClick={onLogout}>
          <span className="nav-label">{strings.signOut}</span>
        </button>
      )}
      <div className="sidebar-foot">
        <button type="button" className="nav-item" onClick={onToggleCollapsed} title="Toggle sidebar">
          {collapsed ? <ChevronsRight size={17} /> : <ChevronsLeft size={17} />}
          <span className="nav-label">{collapsed ? "Expand" : "Collapse"}</span>
        </button>
      </div>
    </aside>
  );
}
