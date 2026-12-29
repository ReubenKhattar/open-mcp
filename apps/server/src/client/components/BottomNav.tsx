import { FolderKanban, LayoutDashboard, MoreHorizontal, UserRound, Users } from "lucide-react";
import type { ViewId } from "./Sidebar";

const TABS: { id: ViewId | "more"; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "board", label: "Board", icon: LayoutDashboard },
  { id: "assigned", label: "Assigned", icon: UserRound },
  { id: "directory", label: "Directory", icon: Users },
  { id: "groups", label: "Groups", icon: FolderKanban },
  { id: "more", label: "More", icon: MoreHorizontal },
];

export function BottomNav({
  view,
  moreOpen,
  onSelect,
  onMore,
}: {
  view: ViewId;
  moreOpen: boolean;
  onSelect: (view: ViewId) => void;
  onMore: () => void;
}) {
  const moreActive = moreOpen || !["board", "assigned", "directory", "groups"].includes(view);
  return (
    <nav className="bottom-nav" aria-label="Phone">
      {TABS.map((tab) => {
        const Icon = tab.icon;
        const active = tab.id === "more" ? moreActive : view === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            className={`bottom-nav-item ${active ? "active" : ""}`}
            aria-label={tab.id === "assigned" ? "Assigned to Me" : tab.id === "groups" ? "Groups & Projects" : tab.label}
            onClick={() => {
              if (tab.id === "more") onMore();
              else onSelect(tab.id);
            }}
          >
            <Icon size={20} />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
