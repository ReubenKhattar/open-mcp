import type { RefObject } from "react";
import { BoardWorkspace, type BoardFilters } from "../components/BoardWorkspace";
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
}) {
  const slice =
    workView === "assigned" || workView === "opened" || workView === "unassigned"
      ? workView
      : workView === "groups"
        ? "mygroups"
        : "";

  return (
    <section className="work-screen">
      <div className="work-toolbar">
        <h1>{strings.work}</h1>
        {!phone && (
          <div className="view-toggle">
            <button type="button" className={viewMode === "table" ? "active" : ""} onClick={() => onViewMode("table")}>List</button>
            <button type="button" className={viewMode === "kanban" ? "active" : ""} onClick={() => onViewMode("kanban")}>Kanban</button>
          </div>
        )}
        {phone && (
          <button type="button" className="secondary sm" onClick={() => onSelectMode(!selectMode)}>
            {selectMode ? strings.cancel : strings.select}
          </button>
        )}
      </div>
      {phone && (
        <label className="phone-search">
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
            aria-label={strings.search}
          />
        </label>
      )}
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
            <span className="chip-count">{counts[view]}</span>
          </button>
        ))}
      </div>
      <div className="work-filters">
        <button type="button" className="secondary sm" onClick={onManage}>Manage</button>
      </div>
      {phone ? (
        <div className="record-cards">
          {loading && <div className="skeleton-card" />}
          {!loading && notes.length === 0 && (
            <p className="empty-state">{workView === "archived" ? strings.noArchived : strings.noRecords}</p>
          )}
          {notes.map((note) => (
            <article key={note.id} className="record-card">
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
              <button type="button" className="record-card-open" onClick={() => onOpen(note.id)}>
                <strong>{note.title}</strong>
                <span>{note.status || "open"}</span>
              </button>
            </article>
          ))}
        </div>
      ) : (
        <BoardWorkspace
          title={strings.work}
          subtitle=""
          notes={notes}
          projects={projects}
          groups={groups}
          members={members}
          filters={{
            ...filters,
            slice,
            includeTrashed: workView === "archived",
            overdueOnly: workView === "overdue",
          }}
          viewMode={viewMode}
          selectedId={selectedId}
          selectedIds={selectedIds}
          queueOnly={workView === "queue"}
          actingAsId={actingAsId}
          myGroupIds={myGroupIds}
          loading={loading}
          onFilters={onFilters}
          onViewMode={onViewMode}
          onOpen={onOpen}
          onSelectedIds={onSelectedIds}
          onBulk={onBulk}
        />
      )}
    </section>
  );
}
