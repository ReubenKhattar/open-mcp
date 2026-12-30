import { KeyRound, LayoutDashboard, Settings, Users } from "lucide-react";
import { strings } from "../../strings";
import type { AreaId } from "../../lib/routes";

const TABS: { id: AreaId; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "work", label: strings.work, icon: LayoutDashboard },
  { id: "members", label: strings.members, icon: Users },
  { id: "connect", label: strings.connect, icon: KeyRound },
  { id: "settings", label: strings.settings, icon: Settings },
];

export function BottomTabBar({
  area,
  onSelect,
}: {
  area: AreaId;
  onSelect: (area: AreaId) => void;
}) {
  return (
    <nav className="bottom-tab-bar" aria-label="Primary">
      {TABS.map((tab) => {
        const Icon = tab.icon;
        const active = area === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            className={`bottom-tab ${active ? "active" : ""}`}
            aria-current={active ? "page" : undefined}
            onClick={() => onSelect(tab.id)}
          >
            <Icon size={20} aria-hidden="true" />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
