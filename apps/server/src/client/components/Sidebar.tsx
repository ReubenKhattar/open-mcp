import {
  BookOpen,
  ChevronsLeft,
  ChevronsRight,
  FolderKanban,
  Inbox,
  KeyRound,
  LayoutDashboard,
  ListTodo,
  Settings,
  UserRound,
  Users,
  UsersRound,
} from "lucide-react";

export type ViewId = "board" | "queue" | "assigned" | "opened" | "unassigned" | "mygroups" | "directory" | "groups" | "keys" | "webhooks" | "setup";

export interface NavCounts {
  board: number;
  queue: number;
  assigned: number;
  opened: number;
  unassigned: number;
  mygroups: number;
  directory: number;
  groups: number;
  keys: number;
}

const ITEMS: { id: ViewId; label: string; icon: typeof LayoutDashboard; countKey?: keyof NavCounts }[] = [
  { id: "board", label: "Board", icon: LayoutDashboard, countKey: "board" },
  { id: "assigned", label: "Assigned to Me", icon: UserRound, countKey: "assigned" },
  { id: "opened", label: "Opened by Me", icon: Inbox, countKey: "opened" },
  { id: "mygroups", label: "My Groups' Work", icon: UsersRound, countKey: "mygroups" },
  { id: "unassigned", label: "Unassigned", icon: ListTodo, countKey: "unassigned" },
  { id: "queue", label: "Queue / Handoffs", icon: ListTodo, countKey: "queue" },
  { id: "directory", label: "Directory", icon: Users, countKey: "directory" },
  { id: "groups", label: "Groups & Projects", icon: FolderKanban, countKey: "groups" },
  { id: "keys", label: "API Keys & Connect", icon: KeyRound, countKey: "keys" },
  { id: "setup", label: "Setup", icon: Settings },
];

export function Sidebar({
  appTitle,
  view,
  counts,
  collapsed,
  mobileOpen,
  onSelect,
  onToggleCollapsed,
  onCloseMobile,
}: {
  appTitle: string;
  view: ViewId;
  counts: NavCounts;
  collapsed: boolean;
  mobileOpen: boolean;
  onSelect: (view: ViewId) => void;
  onToggleCollapsed: () => void;
  onCloseMobile: () => void;
}) {
  return (
    <>
      {mobileOpen && <div className="drawer-backdrop" onClick={onCloseMobile} />}
      <aside className={`sidebar ${collapsed ? "collapsed" : ""} ${mobileOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">
            <BookOpen size={16} />
          </div>
          <div className="brand-copy">
            <strong>{appTitle}</strong>
            <span>Workspace</span>
          </div>
        </div>
        <nav className="nav-list" aria-label="Primary">
          {ITEMS.map((item) => {
            const Icon = item.icon;
            const count = item.countKey ? counts[item.countKey] : undefined;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${view === item.id ? "active" : ""}`}
                onClick={() => {
                  onSelect(item.id);
                  onCloseMobile();
                }}
                title={item.label}
              >
                <Icon size={17} />
                <span className="nav-label">{item.label}</span>
                {typeof count === "number" && <span className="nav-count">{count}</span>}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <button type="button" className="nav-item desktop-only" onClick={onToggleCollapsed} title="Toggle sidebar">
            {collapsed ? <ChevronsRight size={17} /> : <ChevronsLeft size={17} />}
            <span className="nav-label">{collapsed ? "Expand" : "Collapse"}</span>
          </button>
        </div>
      </aside>
    </>
  );
}
