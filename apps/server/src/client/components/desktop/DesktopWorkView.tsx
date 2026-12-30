import { useMemo, useRef } from "react";
import type { AssignmentGroup, BoardNote, DirectoryMember, ProjectRecord } from "../../api";
import { displayStatus, isOverdue, memberName, previewLine, relativeTime, shortId } from "../../lib/display";
import { strings } from "../../strings";
import { GroupPill, KindIcon, MemberPill, PriorityPill, ProjectPill, StatusPill } from "../Pills";
import { applyBoardFilters, type BoardFilters } from "../BoardWorkspace";

const COLUMNS: { id: "open" | "in_progress" | "blocked" | "done"; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "in_progress", label: "In Progress" },
  { id: "blocked", label: "Blocked" },
  { id: "done", label: "Done" },
];

export function DesktopWorkView({
  notes,
  projects,
  groups,
  members,
  filters,
  viewMode,
  selectedId,
  selectedIds,
  queueOnly,
  actingAsId,
  myGroupIds,
  loading,
  stale,
  archived,
  onFilters,
  onOpen,
  onSelectedIds,
  onBulk,
}: {
  notes: BoardNote[];
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  filters: BoardFilters;
  viewMode: "table" | "kanban";
  selectedId: string | null;
  selectedIds: string[];
  queueOnly: boolean;
  actingAsId: string;
  myGroupIds: string[];
  loading: boolean;
  stale: boolean;
  archived: boolean;
  onFilters: (filters: BoardFilters) => void;
  onOpen: (id: string) => void;
  onSelectedIds: (ids: string[]) => void;
  onBulk: (action: Record<string, unknown>) => Promise<void>;
}) {
  const lastChecked = useRef<string | null>(null);
  const filtered = useMemo(
    () => applyBoardFilters(notes, filters, queueOnly, actingAsId, myGroupIds),
    [notes, filters, queueOnly, actingAsId, myGroupIds],
  );
  const visibleIds = filtered.map((note) => note.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));

  function setFilter<K extends keyof BoardFilters>(key: K, value: BoardFilters[K]) {
    onFilters({ ...filters, [key]: value });
  }

  function toggleOne(id: string, checked: boolean, shiftKey: boolean) {
    if (shiftKey && lastChecked.current) {
      const start = visibleIds.indexOf(lastChecked.current);
      const end = visibleIds.indexOf(id);
      if (start !== -1 && end !== -1) {
        const [from, to] = start < end ? [start, end] : [end, start];
        const range = visibleIds.slice(from, to + 1);
        onSelectedIds(checked ? [...new Set([...selectedIds, ...range])] : selectedIds.filter((item) => !range.includes(item)));
        lastChecked.current = id;
        return;
      }
    }
    lastChecked.current = id;
    onSelectedIds(checked ? [...new Set([...selectedIds, id])] : selectedIds.filter((item) => item !== id));
  }

  return (
    <div className={`desktop-work ${stale ? "is-stale" : ""}`}>
      <div className="work-filters desktop-filters">
        <select value={filters.project} onChange={(e) => setFilter("project", e.target.value)} aria-label="Project filter">
          <option value="">All projects</option>
          {projects.map((project) => <option key={project.id} value={project.name}>{project.name}</option>)}
        </select>
        <select value={filters.tag} onChange={(e) => setFilter("tag", e.target.value)} aria-label="Label filter">
          <option value="">All labels</option>
          {[...new Set(notes.flatMap((note) => note.tags))].map((tag) => <option key={tag} value={tag}>{tag}</option>)}
        </select>
        <select value={filters.status} onChange={(e) => setFilter("status", e.target.value)} aria-label="Status filter">
          <option value="">All statuses</option>
          <option value="open">Open</option>
          <option value="in_progress">In Progress</option>
          <option value="blocked">Blocked</option>
          <option value="done">Done</option>
        </select>
        <select value={filters.priority} onChange={(e) => setFilter("priority", e.target.value)} aria-label="Priority filter">
          <option value="">All priorities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="normal">Normal</option>
          <option value="low">Low</option>
        </select>
        <select value={filters.kind} onChange={(e) => setFilter("kind", e.target.value)} aria-label="Kind filter">
          <option value="">All kinds</option>
          <option value="handoff">Handoff</option>
          <option value="task">Task</option>
          <option value="note">Note</option>
        </select>
        <select value={filters.group} onChange={(e) => setFilter("group", e.target.value)} aria-label="Group filter">
          <option value="">All groups</option>
          {groups.map((group) => <option key={group.id} value={group.name}>{group.name}</option>)}
        </select>
      </div>

      {selectedIds.length > 0 && (
        <DesktopBulkBar
          count={selectedIds.length}
          archived={archived}
          members={members}
          onBulk={onBulk}
          onClear={() => onSelectedIds([])}
        />
      )}

      {loading ? (
        <div className="skeleton-rows" aria-busy="true" aria-label="Loading records">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : filtered.length === 0 ? (
        <p className="empty-state">{archived ? strings.noArchived : strings.noRecords}</p>
      ) : viewMode === "kanban" ? (
        <div className="kanban kanban-4">
          {COLUMNS.map((col) => {
            const items = filtered.filter((note) => displayStatus(note) === col.id);
            return (
              <section key={col.id} className="kanban-col">
                <h3><span>{col.label}</span><span className="muted">{items.length}</span></h3>
                <div className="kanban-list">
                  {items.map((note) => (
                    <article key={note.id} className={`kanban-card ${selectedId === note.id ? "selected" : ""}`}>
                      <label className="card-check">
                        <input
                          type="checkbox"
                          aria-label={`Select ${note.title}`}
                          checked={selectedIds.includes(note.id)}
                          onChange={(e) => toggleOne(note.id, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)}
                        />
                      </label>
                      <button type="button" className="kanban-open" onClick={() => onOpen(note.id)}>
                        <div className="row space-between">
                          <span className="id-cell"><KindIcon kind={note.kind} /> {shortId(note.id)}</span>
                          <PriorityPill priority={note.priority || "normal"} />
                        </div>
                        <div className="record-title">{note.title}</div>
                        <div className="record-preview">{previewLine(note.body)}</div>
                        <div className="row">
                          {isOverdue(note) && <span className="pill overdue-pill">Overdue</span>}
                          <ProjectPill name={note.project} />
                          <MemberPill name={memberName(note.assignedTo, note.claimedBy) || "Unassigned"} kind={note.assignedTo?.kind} />
                        </div>
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="table-panel">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="check-cell">
                    <input
                      type="checkbox"
                      aria-label="Select all visible records"
                      checked={allVisibleSelected}
                      onChange={(e) => onSelectedIds(e.target.checked ? visibleIds : [])}
                    />
                  </th>
                  <th>ID / Kind</th>
                  <th>Title</th>
                  <th>Status</th>
                  <th>Priority</th>
                  <th>Project</th>
                  <th>Caller</th>
                  <th>Assigned To</th>
                  <th>Group</th>
                  <th>Due</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((note) => (
                  <tr key={note.id} className={selectedId === note.id ? "selected" : ""} onClick={() => onOpen(note.id)}>
                    <td className="check-cell" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${note.title}`}
                        checked={selectedIds.includes(note.id)}
                        onChange={(e) => toggleOne(note.id, e.target.checked, (e.nativeEvent as MouseEvent).shiftKey)}
                      />
                    </td>
                    <td><span className="id-cell"><KindIcon kind={note.kind} /> {shortId(note.id)}</span></td>
                    <td className="title-cell">
                      <div className="record-title">{note.title}</div>
                      <div className="record-preview">{previewLine(note.body)}</div>
                      {isOverdue(note) && <span className="pill overdue-pill">Overdue</span>}
                    </td>
                    <td><StatusPill status={displayStatus(note)} /></td>
                    <td><PriorityPill priority={note.priority || "normal"} /></td>
                    <td><ProjectPill name={note.project} /></td>
                    <td><MemberPill name={memberName(note.caller, note.source) || "—"} kind={note.caller?.kind} /></td>
                    <td><MemberPill name={memberName(note.assignedTo, note.claimedBy) || "Unassigned"} kind={note.assignedTo?.kind} /></td>
                    <td><GroupPill name={note.audience} /></td>
                    <td className="muted">{note.dueAt ? new Date(note.dueAt).toLocaleString() : "—"}</td>
                    <td className="muted">{relativeTime(note.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function DesktopBulkBar({
  count,
  archived,
  members,
  onBulk,
  onClear,
}: {
  count: number;
  archived: boolean;
  members: DirectoryMember[];
  onBulk: (action: Record<string, unknown>) => Promise<void>;
  onClear: () => void;
}) {
  return (
    <div className="bulk-bar desktop-bulk" role="region" aria-label="Bulk actions">
      <strong>{strings.selectedCount(count)}</strong>
      <label>
        <span className="sr-only">{strings.assign}</span>
        <select
          defaultValue=""
          aria-label="Bulk assign to"
          onChange={(e) => {
            if (e.target.value) void onBulk({ assignedToId: e.target.value });
          }}
        >
          <option value="">{strings.assign}</option>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </label>
      <label>
        <span className="sr-only">{strings.setStatus}</span>
        <select
          defaultValue=""
          aria-label="Bulk set status"
          onChange={(e) => {
            if (e.target.value) void onBulk({ status: e.target.value });
          }}
        >
          <option value="">{strings.setStatus}</option>
          <option value="open">Open</option>
          <option value="claimed">Claimed</option>
          <option value="done">Done</option>
          <option value="blocked">Blocked</option>
        </select>
      </label>
      <label>
        <span className="sr-only">{strings.addLabel}</span>
        <input
          aria-label={strings.addLabel}
          placeholder={strings.addLabel}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const value = (e.target as HTMLInputElement).value.trim();
              if (value) void onBulk({ addTag: value });
            }
          }}
        />
      </label>
      {archived ? (
        <button type="button" className="secondary sm" onClick={() => void onBulk({ restore: true })}>{strings.restore}</button>
      ) : (
        <button type="button" className="danger sm" onClick={() => void onBulk({ archive: true })}>{strings.archive}</button>
      )}
      <button type="button" className="secondary sm" onClick={onClear}>Clear selection</button>
    </div>
  );
}
