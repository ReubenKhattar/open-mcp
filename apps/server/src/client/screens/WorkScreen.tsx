import { useRef, useState, type RefObject } from "react";
import { type BoardFilters } from "../components/BoardWorkspace";
import { DesktopWorkView } from "../components/desktop/DesktopWorkView";
import { ManagePanel } from "../components/desktop/ManagePanel";
import type { AssignmentGroup, BoardNote, DirectoryMember, ProjectRecord } from "../api";
import { WORK_VIEWS, type WorkView } from "../lib/routes";
import { strings } from "../strings";

export function WorkScreen({
  notes,
  projects,
  groups,
  members,
  filters,
  viewMode,
  selectedId,
  selectedIds,
  workView,
  counts,
  actingAsId,
  myGroupIds,
  loading,
  phone,
  selectMode,
  stale,
  manage,
  searchInputRef,
  onWorkView,
  onSearch,
  onFilters,
  onViewMode,
  onOpen,
  onSelectedIds,
  onSelectMode,
  onBulk,
  onManage,
  onCloseManage,
  onReload,
  onNewRecord,
}: {
  notes: BoardNote[];
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  filters: BoardFilters;
  viewMode: "table" | "kanban";
  selectedId: string | null;
  selectedIds: string[];
  workView: WorkView;
  counts: Record<WorkView, number>;
  actingAsId: string;
  myGroupIds: string[];
  loading: boolean;
  phone: boolean;
  selectMode: boolean;
  stale?: boolean;
  manage?: boolean;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onWorkView: (view: WorkView) => void;
  onSearch: (value: string) => void;
  onFilters: (filters: BoardFilters) => void;
  onViewMode: (mode: "table" | "kanban") => void;
  onOpen: (id: string) => void;
  onSelectedIds: (ids: string[]) => void;
  onSelectMode: (on: boolean) => void;
  onBulk: (action: Record<string, unknown>) => Promise<void>;
  onManage: () => void;
  onCloseManage?: () => void;
  onReload?: () => Promise<void>;
  onNewRecord?: () => void;
}) {
  const [localManage, setLocalManage] = useState(false);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const manageOpen = manage ?? localManage;
  const slice =
    workView === "assigned" || workView === "opened" || workView === "unassigned"
      ? workView
      : workView === "groups"
        ? "mygroups"
        : "";
  const desktopFilters: BoardFilters = {
    ...filters,
    slice,
    includeTrashed: workView === "archived",
    overdueOnly: workView === "overdue",
  };

  return (
    <section className="work-screen">
      <div className="work-toolbar">
        <h1>{strings.work}</h1>
        {!phone && (
          <div className="view-toggle">
            <button type="button" className={viewMode === "table" ? "active" : ""} onClick={() => onViewMode("table")}>{strings.list}</button>
            <button type="button" className={viewMode === "kanban" ? "active" : ""} onClick={() => onViewMode("kanban")}>{strings.kanban}</button>
          </div>
        )}
        {phone && (
          <button type="button" className="secondary sm" onClick={() => onSelectMode(!selectMode)}>
            {selectMode ? strings.cancel : strings.select}
          </button>
        )}
      </div>
      <label className="phone-search work-search">
        <span className="sr-only">{strings.search}</span>
        <input
          ref={searchInputRef}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="off"
          value={filters.search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={strings.searchPlaceholder}
          aria-label="Global search"
        />
      </label>
      <div className="view-chips" role="tablist" aria-label="Saved views">
        {WORK_VIEWS.map((view) => (
          <button
            key={view}
            type="button"
            role="tab"
            aria-selected={workView === view}
            className={`view-chip ${workView === view ? "active" : ""}`}
            onClick={() => onWorkView(view)}
          >
            {strings.chips[view]}
            {!loading && <span className="chip-count">{counts[view]}</span>}
          </button>
        ))}
      </div>
      <div className="work-filters">
        <button type="button" className="secondary sm" onClick={() => { setLocalManage(true); onManage(); }}>{strings.manage}</button>
      </div>
      {stale && <p className="muted stale-note">{strings.staleList}</p>}
      {manageOpen && !phone && (
        <ManagePanel
          projects={projects}
          onClose={() => { setLocalManage(false); onCloseManage?.(); }}
          onReload={async () => { await onReload?.(); }}
        />
      )}
      {phone ? (
        <div className="record-cards">
          {loading && <div className="skeleton-card" />}
          {!loading && notes.length === 0 && (
            <div className="empty-state">
              <p>{workView === "archived" ? strings.noArchived : strings.noRecords}</p>
              {onNewRecord && workView !== "archived" && <button type="button" onClick={onNewRecord}>{strings.newRecord}</button>}
            </div>
          )}
          {notes.map((note) => (
            <article
              key={note.id}
              className="record-card"
              onPointerDown={() => {
                longPressed.current = false;
                pressTimer.current = window.setTimeout(() => {
                  longPressed.current = true;
                  onSelectMode(true);
                  onSelectedIds(selectedIds.includes(note.id) ? selectedIds : [...selectedIds, note.id]);
                }, 450);
              }}
              onPointerUp={() => {
                if (pressTimer.current) window.clearTimeout(pressTimer.current);
                pressTimer.current = null;
              }}
              onPointerCancel={() => {
                if (pressTimer.current) window.clearTimeout(pressTimer.current);
                pressTimer.current = null;
              }}
            >
              {selectMode && (
                <label className="card-check">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(note.id)}
                    onChange={(e) => {
                      onSelectedIds(e.target.checked ? [...selectedIds, note.id] : selectedIds.filter((id) => id !== note.id));
                    }}
                    aria-label={`Select ${note.title}`}
                  />
                </label>
              )}
              <button
                type="button"
                className="record-card-open"
                onClick={() => {
                  if (longPressed.current) {
                    longPressed.current = false;
                    return;
                  }
                  if (selectMode) {
                    onSelectedIds(selectedIds.includes(note.id) ? selectedIds.filter((id) => id !== note.id) : [...selectedIds, note.id]);
                    return;
                  }
                  onOpen(note.id);
                }}
              >
                <strong>{note.title}</strong>
                <span>{note.status || "open"}</span>
              </button>
            </article>
          ))}
        </div>
      ) : (
        <DesktopWorkView
          notes={notes}
          projects={projects}
          groups={groups}
          members={members}
          filters={desktopFilters}
          viewMode={viewMode}
          selectedId={selectedId}
          selectedIds={selectedIds}
          queueOnly={workView === "queue"}
          actingAsId={actingAsId}
          myGroupIds={myGroupIds}
          loading={loading}
          stale={Boolean(stale)}
          archived={workView === "archived"}
          onFilters={onFilters}
          onOpen={onOpen}
          onSelectedIds={onSelectedIds}
          onBulk={onBulk}
        />
      )}
      {!phone && !loading && notes.length === 0 && onNewRecord && workView !== "archived" && (
        <button type="button" onClick={onNewRecord}>{strings.newRecord}</button>
      )}
    </section>
  );
}
