import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { apiFetch, type AssignmentGroup, type BoardNote, type BoardPayload, type DirectoryMember, type ProjectRecord } from "../api";
import { applyBoardFilters, type BoardFilters } from "../components/BoardWorkspace";
import { DesktopWorkView } from "../components/desktop/DesktopWorkView";
import { ManagePanel } from "../components/desktop/ManagePanel";
import { Sheet } from "../components/shell/Sheet";
import { useInfiniteScroll } from "../lib/paging";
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
  refreshToken,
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
  refreshToken?: number;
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
  const [filterOpen, setFilterOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const pullStart = useRef<number | null>(null);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const [pagedNotes, setPagedNotes] = useState<BoardNote[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  const loadedCount = useRef(50);
  const pageQueue = useRef(Promise.resolve());

  function enqueuePage(task: () => Promise<void>) {
    const run = pageQueue.current.then(task, task);
    pageQueue.current = run.then(() => undefined, () => undefined);
    return run;
  }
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

  const loadPage = useCallback(async (next?: string | null) => {
    await enqueuePage(async () => {
      setPaging(true);
      try {
        const params = new URLSearchParams({ includeTrashed: "true", limit: "50" });
        if (next) params.set("cursor", next);
        const data = await apiFetch<BoardPayload>(`/api/board?${params.toString()}`);
        setPagedNotes((current) => {
          const base = next && current ? current : [];
          const merged = [...base, ...data.notes.filter((note) => !base.some((item) => item.id === note.id))];
          loadedCount.current = merged.length;
          return merged;
        });
        setCursor(data.nextCursor ?? null);
      } catch {
        if (!next) setPagedNotes(null);
      } finally {
        setPaging(false);
      }
    });
  }, []);

  const reloadLoaded = useCallback(async () => {
    await enqueuePage(async () => {
      setPaging(true);
      try {
        let next: string | null = null;
        let merged: BoardNote[] = [];
        do {
          const params = new URLSearchParams({ includeTrashed: "true", limit: "50" });
          if (next) params.set("cursor", next);
          const data = await apiFetch<BoardPayload>(`/api/board?${params.toString()}`);
          merged = [...merged, ...data.notes.filter((note) => !merged.some((item) => item.id === note.id))];
          next = data.nextCursor ?? null;
        } while (next && merged.length < loadedCount.current);
        loadedCount.current = merged.length;
        setPagedNotes(merged);
        setCursor(next);
      } catch {
        setPagedNotes(null);
      } finally {
        setPaging(false);
      }
    });
  }, []);

  useEffect(() => {
    loadedCount.current = 50;
    void loadPage();
  }, [loadPage, workView]);

  useEffect(() => {
    if (refreshToken) void reloadLoaded();
  }, [refreshToken, reloadLoaded]);

  const source = pagedNotes ?? notes;
  const visibleNotes = applyBoardFilters(
    source,
    {
      ...filters,
      slice,
      includeTrashed: workView === "archived",
      overdueOnly: workView === "overdue",
    },
    workView === "queue",
    actingAsId,
    myGroupIds,
  ).filter((note) => (workView === "archived" ? Boolean(note.trashedAt) : true));

  const loadMore = useCallback(() => {
    if (cursor) void loadPage(cursor);
  }, [cursor, loadPage]);
  const sentinel = useInfiniteScroll(Boolean(phone && cursor), loadMore, paging);

  return (
    <section
      className="work-screen"
      onTouchStart={(event) => {
        const top = document.scrollingElement?.scrollTop ?? 0;
        pullStart.current = phone && top <= 0 ? event.touches[0]?.clientY ?? null : null;
      }}
      onTouchEnd={(event) => {
        const start = pullStart.current;
        const end = event.changedTouches[0]?.clientY;
        pullStart.current = null;
        if (!phone || start == null || end == null || end - start < 72 || !onReload || refreshing) return;
        setRefreshing(true);
        void onReload().finally(() => setRefreshing(false));
      }}
    >
      {refreshing && <p className="muted" role="status">Refreshing…</p>}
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
        {phone && (
          <button type="button" className="secondary" onClick={() => setFilterOpen(true)}>Filters</button>
        )}
        <button type="button" className="secondary" onClick={() => { setLocalManage(true); onManage(); }}>{strings.manage}</button>
      </div>
      {stale && <p className="muted stale-note">{strings.staleList}</p>}
      {manageOpen && !phone && (
        <ManagePanel
          projects={projects}
          onClose={() => { setLocalManage(false); onCloseManage?.(); }}
          onReload={async () => { await onReload?.(); }}
        />
      )}
      {manageOpen && phone && (
        <Sheet title={strings.manage} onClose={() => { setLocalManage(false); onCloseManage?.(); }}>
          <ManagePanel
            projects={projects}
            embedded
            onClose={() => { setLocalManage(false); onCloseManage?.(); }}
            onReload={async () => { await onReload?.(); }}
          />
        </Sheet>
      )}
      {filterOpen && phone && (
        <Sheet title="Filters" onClose={() => setFilterOpen(false)}>
          <div className="phone-filter-sheet">
            <label>
              Project
              <select value={filters.project} onChange={(e) => onFilters({ ...filters, project: e.target.value })} aria-label="Project filter">
                <option value="">All projects</option>
                {projects.map((project) => <option key={project.id} value={project.name}>{project.name}</option>)}
              </select>
            </label>
            <label>
              Label
              <select value={filters.tag} onChange={(e) => onFilters({ ...filters, tag: e.target.value })} aria-label="Label filter">
                <option value="">All labels</option>
                {[...new Set(notes.flatMap((note) => note.tags))].map((tag) => <option key={tag} value={tag}>{tag}</option>)}
              </select>
            </label>
            <label>
              Status
              <select value={filters.status} onChange={(e) => onFilters({ ...filters, status: e.target.value })} aria-label="Status filter">
                <option value="">All statuses</option>
                <option value="open">Open</option>
                <option value="in_progress">In Progress</option>
                <option value="blocked">Blocked</option>
                <option value="done">Done</option>
              </select>
            </label>
            <label>
              Priority
              <select value={filters.priority} onChange={(e) => onFilters({ ...filters, priority: e.target.value })} aria-label="Priority filter">
                <option value="">All priorities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </select>
            </label>
            <label>
              Kind
              <select value={filters.kind} onChange={(e) => onFilters({ ...filters, kind: e.target.value })} aria-label="Kind filter">
                <option value="">All kinds</option>
                <option value="handoff">Handoff</option>
                <option value="task">Task</option>
                <option value="note">Note</option>
              </select>
            </label>
          </div>
        </Sheet>
      )}
      {phone ? (
        <div className="record-cards">
          {loading && <div className="skeleton-card" />}
          {!loading && visibleNotes.length === 0 && (
            <div className="empty-state">
              <p>{workView === "archived" ? strings.noArchived : strings.noRecords}</p>
              {onNewRecord && workView !== "archived" && <button type="button" onClick={onNewRecord}>{strings.newRecord}</button>}
            </div>
          )}
          {visibleNotes.map((note) => (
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
          notes={visibleNotes}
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
      {cursor && (phone ? <div ref={sentinel} className="infinite-sentinel" data-testid="records-sentinel" /> : (
        <div className="load-more-row">
          <button type="button" className="secondary" disabled={paging} onClick={loadMore}>{strings.loadMore}</button>
        </div>
      ))}
      {!phone && !loading && visibleNotes.length === 0 && onNewRecord && workView !== "archived" && (
        <button type="button" onClick={onNewRecord}>{strings.newRecord}</button>
      )}
    </section>
  );
}
