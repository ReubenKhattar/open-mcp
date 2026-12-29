import { useMemo, useState } from "react";
import {
  CheckCircle2,
  CircleDot,
  Clock3,
  Columns3,
  Flag,
  FolderKanban,
  Hash,
  LayoutList,
  ListTodo,
  UserRound,
  Users,
} from "lucide-react";
import type { AssignmentGroup, BoardNote, DirectoryMember, ProjectRecord } from "../api";
import {
  displayStatus,
  isOverdue,
  matchesStatusFilter,
  memberName,
  previewLine,
  relativeTime,
  shortId,
} from "../lib/display";
import { usePhoneLayout } from "../lib/phone";
import { GroupPill, KindIcon, MemberPill, PriorityPill, ProjectPill, StatusPill } from "./Pills";

export interface BoardFilters {
  search: string;
  project: string;
  group: string;
  kind: string;
  status: string;
  priority: string;
  tag: string;
  callerId: string;
  assignedToId: string;
  includeTrashed: boolean;
  overdueOnly: boolean;
  sort: "updated" | "due" | "priority";
  kpi: "" | "active" | "queue" | "progress" | "done" | "overdue";
  slice: "" | "assigned" | "opened" | "unassigned" | "mygroups";
}

export const EMPTY_FILTERS: BoardFilters = {
  search: "",
  project: "",
  group: "",
  kind: "",
  status: "",
  priority: "",
  tag: "",
  callerId: "",
  assignedToId: "",
  includeTrashed: false,
  overdueOnly: false,
  sort: "updated",
  kpi: "",
  slice: "",
};

const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, normal: 2, low: 3 };

export function applyBoardFilters(
  notes: BoardNote[],
  filters: BoardFilters,
  queueOnly = false,
  actingAsId = "",
  myGroupIds: string[] = [],
): BoardNote[] {
  const filtered = notes.filter((note) => {
    if (!filters.includeTrashed && note.trashedAt) return false;
    if (queueOnly && note.kind === "note") return false;
    if (queueOnly && filters.kpi !== "done" && filters.status !== "done" && note.status === "done") return false;
    if (filters.project && note.project.toLowerCase() !== filters.project.toLowerCase()) return false;
    if (filters.group && note.audience.toLowerCase() !== filters.group.toLowerCase()) return false;
    if (filters.kind && note.kind !== filters.kind) return false;
    if (filters.priority && (note.priority || "normal") !== filters.priority) return false;
    if (filters.tag && !note.tags.map((t) => t.toLowerCase()).includes(filters.tag.toLowerCase())) return false;
    if (filters.callerId && note.callerId !== filters.callerId) return false;
    if (filters.assignedToId && note.assignedToId !== filters.assignedToId) return false;
    if (filters.slice === "assigned" && note.assignedToId !== actingAsId) return false;
    if (filters.slice === "opened" && note.callerId !== actingAsId) return false;
    if (filters.slice === "unassigned" && (note.assignedToId || note.claimedBy)) return false;
    if (filters.slice === "mygroups" && (!note.groupId || !myGroupIds.includes(note.groupId))) return false;
    if (!matchesStatusFilter(note, filters.status)) return false;
    if (filters.kpi === "active" && note.trashedAt) return false;
    if (filters.kpi === "queue" && !(note.kind !== "note" && displayStatus(note) === "open")) return false;
    if (filters.kpi === "progress" && displayStatus(note) !== "in_progress") return false;
    if (filters.kpi === "done" && displayStatus(note) !== "done") return false;
    if ((filters.kpi === "overdue" || filters.overdueOnly) && !isOverdue(note)) return false;
    if (filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      const hay = `${note.id} ${note.title} ${note.body} ${note.project} ${note.audience} ${note.claimedBy} ${note.caller?.name ?? ""} ${note.assignedTo?.name ?? ""} ${note.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return filtered.sort((a, b) => {
    if (filters.sort === "due") {
      const aDue = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
      const bDue = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
      return aDue - bDue;
    }
    if (filters.sort === "priority") {
      return (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2);
    }
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

export function BoardWorkspace({
  title,
  subtitle,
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
  onFilters,
  onViewMode,
  onOpen,
  onSelectedIds,
  onBulk,
}: {
  title: string;
  subtitle: string;
  notes: BoardNote[];
  projects: ProjectRecord[];
  groups: AssignmentGroup[];
  members: DirectoryMember[];
  filters: BoardFilters;
  viewMode: "table" | "kanban";
  selectedId: string | null;
  selectedIds: string[];
  queueOnly?: boolean;
  actingAsId: string;
  myGroupIds?: string[];
  loading: boolean;
  onFilters: (next: BoardFilters) => void;
  onViewMode: (mode: "table" | "kanban") => void;
  onOpen: (id: string) => void;
  onSelectedIds: (ids: string[]) => void;
  onBulk: (action: { assignedToId?: string; status?: string; archive?: boolean }) => Promise<void>;
}) {
  const phone = usePhoneLayout();
  const [bulkAssign, setBulkAssign] = useState("");
  const [bulkStatus, setBulkStatus] = useState("");
  const activeNotes = notes.filter((n) => !n.trashedAt);
  const kpis = {
    active: activeNotes.length,
    queue: activeNotes.filter((n) => n.kind !== "note" && displayStatus(n) === "open").length,
    progress: activeNotes.filter((n) => displayStatus(n) === "in_progress").length,
    done: activeNotes.filter((n) => displayStatus(n) === "done").length,
    overdue: activeNotes.filter((n) => isOverdue(n)).length,
  };
  const filtered = applyBoardFilters(notes, filters, queueOnly, actingAsId, myGroupIds ?? []);
  const visibleIds = useMemo(() => filtered.map((note) => note.id), [filtered]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
  const chips = [
    filters.project && { key: "project", label: `Project: ${filters.project}` },
    filters.group && { key: "group", label: `Group: ${filters.group}` },
    filters.kind && { key: "kind", label: `Kind: ${filters.kind}` },
    filters.status && { key: "status", label: `Status: ${filters.status.replace("_", " ")}` },
    filters.priority && { key: "priority", label: `Priority: ${filters.priority}` },
    filters.tag && { key: "tag", label: `Tag: ${filters.tag}` },
    filters.callerId && { key: "callerId", label: `Caller: ${members.find((m) => m.id === filters.callerId)?.name ?? filters.callerId}` },
    filters.assignedToId && { key: "assignedToId", label: `Assigned: ${members.find((m) => m.id === filters.assignedToId)?.name ?? filters.assignedToId}` },
    filters.kpi && { key: "kpi", label: `KPI: ${filters.kpi}` },
    filters.overdueOnly && { key: "overdueOnly", label: "Overdue" },
    filters.search && { key: "search", label: `Search: ${filters.search}` },
  ].filter(Boolean) as { key: keyof BoardFilters; label: string }[];

  function setFilter<K extends keyof BoardFilters>(key: K, value: BoardFilters[K]) {
    onFilters({ ...filters, [key]: value, ...(key !== "kpi" ? {} : { status: "" }) });
  }

  function clearAll() {
    onFilters({ ...EMPTY_FILTERS, includeTrashed: filters.includeTrashed, slice: filters.slice, sort: filters.sort });
  }

  function toggleOne(id: string, checked: boolean) {
    onSelectedIds(checked ? [...new Set([...selectedIds, id])] : selectedIds.filter((item) => item !== id));
  }

  const columns: { id: "open" | "in_progress" | "blocked" | "done"; label: string }[] = [
    { id: "open", label: "Open" },
    { id: "in_progress", label: "In Progress" },
    { id: "blocked", label: "Blocked" },
    { id: "done", label: "Done" },
  ];

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <div className="view-toggle">
          <button type="button" className={viewMode === "table" ? "active" : ""} onClick={() => onViewMode("table")}>
            <LayoutList size={14} /> List
          </button>
          <button type="button" className={viewMode === "kanban" ? "active" : ""} onClick={() => onViewMode("kanban")}>
            <Columns3 size={14} /> Kanban
          </button>
        </div>
      </div>

      <div className="kpi-row">
        <button type="button" className={`kpi-tile ${filters.kpi === "active" ? "active" : ""}`} onClick={() => setFilter("kpi", filters.kpi === "active" ? "" : "active")}>
          <span className="kpi-icon"><ListTodo size={16} /></span>
          <span><div className="kpi-label">Active Records</div><div className="kpi-value">{kpis.active}</div></span>
        </button>
        <button type="button" className={`kpi-tile ${filters.kpi === "queue" ? "active" : ""}`} onClick={() => setFilter("kpi", filters.kpi === "queue" ? "" : "queue")}>
          <span className="kpi-icon info"><Clock3 size={16} /></span>
          <span><div className="kpi-label">Open Queue</div><div className="kpi-value">{kpis.queue}</div></span>
        </button>
        <button type="button" className={`kpi-tile ${filters.kpi === "progress" ? "active" : ""}`} onClick={() => setFilter("kpi", filters.kpi === "progress" ? "" : "progress")}>
          <span className="kpi-icon warn"><CircleDot size={16} /></span>
          <span><div className="kpi-label">In Progress</div><div className="kpi-value">{kpis.progress}</div></span>
        </button>
        <button type="button" className={`kpi-tile ${filters.kpi === "done" ? "active" : ""}`} onClick={() => setFilter("kpi", filters.kpi === "done" ? "" : "done")}>
          <span className="kpi-icon ok"><CheckCircle2 size={16} /></span>
          <span><div className="kpi-label">Completed</div><div className="kpi-value">{kpis.done}</div></span>
        </button>
        <button type="button" className={`kpi-tile ${filters.kpi === "overdue" ? "active" : ""}`} onClick={() => setFilter("kpi", filters.kpi === "overdue" ? "" : "overdue")}>
          <span className="kpi-icon"><Clock3 size={16} /></span>
          <span><div className="kpi-label">Overdue</div><div className="kpi-value">{kpis.overdue}</div></span>
        </button>
      </div>

      <div className="toolbar">
        <input className="search-input" value={filters.search} onChange={(e) => setFilter("search", e.target.value)} placeholder="Filter this view…" />
        <select value={filters.status} onChange={(e) => setFilter("status", e.target.value)}>
          <option value="">All statuses</option>
          <option value="open">Open</option>
          <option value="in_progress">In Progress</option>
          <option value="blocked">Blocked</option>
          <option value="done">Done</option>
        </select>
        <select value={filters.priority} onChange={(e) => setFilter("priority", e.target.value)}>
          <option value="">All priorities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="normal">Normal</option>
          <option value="low">Low</option>
        </select>
        <select value={filters.kind} onChange={(e) => setFilter("kind", e.target.value)}>
          <option value="">All kinds</option>
          <option value="handoff">Handoff</option>
          <option value="task">Task</option>
          <option value="note">Note</option>
        </select>
        <select value={filters.project} onChange={(e) => setFilter("project", e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
        </select>
        <select value={filters.assignedToId} onChange={(e) => setFilter("assignedToId", e.target.value)}>
          <option value="">All assignees</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select value={filters.callerId} onChange={(e) => setFilter("callerId", e.target.value)}>
          <option value="">All callers</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select value={filters.group} onChange={(e) => setFilter("group", e.target.value)}>
          <option value="">All groups</option>
          {groups.map((g) => <option key={g.id} value={g.name}>{g.name}</option>)}
        </select>
        <select value={filters.sort} onChange={(e) => setFilter("sort", e.target.value as BoardFilters["sort"])} aria-label="Sort records">
          <option value="updated">Sort: Updated</option>
          <option value="due">Sort: Due Date</option>
          <option value="priority">Sort: Priority</option>
        </select>
        <label className="row muted" style={{ gap: 6 }}>
          <input type="checkbox" checked={filters.overdueOnly} onChange={(e) => setFilter("overdueOnly", e.target.checked)} style={{ minHeight: "auto" }} />
          Overdue
        </label>
        <label className="row muted" style={{ gap: 6 }}>
          <input type="checkbox" checked={filters.includeTrashed} onChange={(e) => setFilter("includeTrashed", e.target.checked)} style={{ minHeight: "auto" }} />
          Archived
        </label>
      </div>

      {chips.length > 0 && (
        <div className="filter-chips">
          {chips.map((chip) => (
            <button key={chip.key} type="button" className="chip" onClick={() => setFilter(chip.key, (chip.key === "overdueOnly" ? false : "") as never)}>
              {chip.label} ×
            </button>
          ))}
          <button type="button" className="chip" onClick={clearAll}>Clear all</button>
        </div>
      )}

      {selectedIds.length > 0 && (
        <div className="bulk-bar" role="region" aria-label="Bulk actions">
          <strong>{selectedIds.length} selected</strong>
          <select value={bulkAssign} onChange={(e) => setBulkAssign(e.target.value)} aria-label="Bulk assign to">
            <option value="">Assign To…</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <button type="button" className="secondary sm" disabled={!bulkAssign} onClick={() => void onBulk({ assignedToId: bulkAssign })}>
            Assign
          </button>
          <select value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)} aria-label="Bulk set status">
            <option value="">Set Status…</option>
            <option value="open">Open</option>
            <option value="claimed">Claimed</option>
            <option value="done">Done</option>
            <option value="blocked">Blocked</option>
          </select>
          <button type="button" className="secondary sm" disabled={!bulkStatus} onClick={() => void onBulk({ status: bulkStatus })}>
            Apply Status
          </button>
          <button type="button" className="danger sm" onClick={() => void onBulk({ archive: true })}>Archive</button>
          <button type="button" className="secondary sm" onClick={() => onSelectedIds([])}>Clear selection</button>
        </div>
      )}

      {loading ? (
        <p className="muted">Loading records…</p>
      ) : viewMode === "kanban" ? (
        <div className="kanban kanban-4">
          {columns.map((col) => {
            const items = filtered.filter((n) => displayStatus(n) === col.id);
            return (
              <section key={col.id} className="kanban-col">
                <h3><span>{col.label}</span><span className="muted">{items.length}</span></h3>
                <div className="kanban-list">
                  {items.map((note) => (
                    <button key={note.id} type="button" className={`kanban-card ${selectedId === note.id ? "selected" : ""}`} onClick={() => onOpen(note.id)}>
                      <div className="row space-between">
                        <span className="id-cell"><KindIcon kind={note.kind} /> {shortId(note.id)}</span>
                        <PriorityPill priority={note.priority || "normal"} onClick={() => setFilter("priority", note.priority || "normal")} />
                      </div>
                      <div className="record-title" style={{ marginTop: 6 }}>{note.title}</div>
                      <div className="record-preview">{previewLine(note.body)}</div>
                      <div className="row" style={{ marginTop: 8 }}>
                        {isOverdue(note) && <span className="pill overdue-pill">Overdue</span>}
                        {note.openBlockerCount > 0 && <span className="pill danger">Blocked by {note.openBlockerCount}</span>}
                        {note.parentId && <span className="pill">Subtask</span>}
                        {note.subtaskCount > 0 && <span className="pill">{note.subtaskCount} subtask{note.subtaskCount === 1 ? "" : "s"}</span>}
                      </div>
                      <div className="row" style={{ marginTop: 8 }}>
                        <ProjectPill name={note.project} onClick={() => setFilter("project", note.project)} />
                        <MemberPill
                          name={memberName(note.assignedTo, note.claimedBy)}
                          kind={note.assignedTo?.kind}
                          onClick={() => note.assignedToId && setFilter("assignedToId", note.assignedToId)}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <>
        {phone && <div className="phone-card-list" aria-label="Record cards">
          {loading ? <p className="muted">Loading records…</p> : filtered.length === 0 ? <p className="muted">No records match the current filters.</p> : filtered.map((note) => (
            <button key={note.id} type="button" className={`record-card ${selectedId === note.id ? "selected" : ""}`} onClick={() => onOpen(note.id)}>
              <div className="row space-between">
                <span className="id-cell"><KindIcon kind={note.kind} /> {shortId(note.id)}</span>
                <span className="pill">{displayStatus(note).replace("_", " ")}</span>
              </div>
              <div className="record-title">{note.title}</div>
              <div className="record-preview">{previewLine(note.body)}</div>
              <div className="row">
                <span className="pill">{note.priority || "normal"}</span>
                <span className="pill accent">{note.project || "Inbox"}</span>
                <span className="pill">{memberName(note.assignedTo, note.claimedBy) || "Unassigned"}</span>
              </div>
            </button>
          ))}
        </div>}
        {!phone && <div className="table-panel desktop-table">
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
                  <th><span className="th-label"><Hash size={12} /> ID / Kind</span></th>
                  <th><span className="th-label"><LayoutList size={12} /> Title</span></th>
                  <th><span className="th-label"><CircleDot size={12} /> Status</span></th>
                  <th><span className="th-label"><Flag size={12} /> Priority</span></th>
                  <th><span className="th-label"><FolderKanban size={12} /> Project</span></th>
                  <th><span className="th-label"><UserRound size={12} /> Caller</span></th>
                  <th><span className="th-label"><UserRound size={12} /> Assigned To</span></th>
                  <th><span className="th-label"><Users size={12} /> Group</span></th>
                  <th><span className="th-label"><Clock3 size={12} /> Due</span></th>
                  <th><span className="th-label"><Clock3 size={12} /> Updated</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr><td colSpan={11} className="muted">No records match the current filters.</td></tr>
                ) : filtered.map((note) => (
                  <tr key={note.id} className={selectedId === note.id ? "selected" : ""} onClick={() => onOpen(note.id)}>
                    <td className="check-cell" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${note.title}`}
                        checked={selectedIds.includes(note.id)}
                        onChange={(e) => toggleOne(note.id, e.target.checked)}
                      />
                    </td>
                    <td>
                      <span className="id-cell"><KindIcon kind={note.kind} /> {shortId(note.id)}</span>
                    </td>
                    <td className="title-cell">
                      <div className="record-title">{note.title}</div>
                      <div className="record-preview">{previewLine(note.body)}</div>
                      <div className="row" style={{ marginTop: 4 }}>
                        {isOverdue(note) && <span className="pill overdue-pill">Overdue</span>}
                        {note.openBlockerCount > 0 && <span className="pill danger">Blocked</span>}
                        {note.parentId && <span className="pill">Subtask</span>}
                      </div>
                      <div className="mobile-meta">
                        <StatusPill status={displayStatus(note)} onClick={() => setFilter("status", displayStatus(note))} />
                        <PriorityPill priority={note.priority || "normal"} onClick={() => setFilter("priority", note.priority || "normal")} />
                        <MemberPill name={memberName(note.assignedTo, note.claimedBy) || "Unassigned"} onClick={() => note.assignedToId && setFilter("assignedToId", note.assignedToId)} />
                      </div>
                    </td>
                    <td><StatusPill status={displayStatus(note)} onClick={() => setFilter("status", displayStatus(note))} /></td>
                    <td><PriorityPill priority={note.priority || "normal"} onClick={() => setFilter("priority", note.priority || "normal")} /></td>
                    <td><ProjectPill name={note.project} onClick={() => setFilter("project", note.project)} /></td>
                    <td>
                      <MemberPill
                        name={memberName(note.caller, note.source) || "—"}
                        kind={note.caller?.kind}
                        onClick={() => note.callerId && setFilter("callerId", note.callerId)}
                      />
                    </td>
                    <td>
                      <MemberPill
                        name={memberName(note.assignedTo, note.claimedBy)}
                        kind={note.assignedTo?.kind}
                        onClick={() => note.assignedToId && setFilter("assignedToId", note.assignedToId)}
                      />
                    </td>
                    <td><GroupPill name={note.audience} onClick={() => setFilter("group", note.audience)} /></td>
                    <td className="muted">{note.dueAt ? new Date(note.dueAt).toLocaleString() : "—"}</td>
                    <td className="muted">{relativeTime(note.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>}
        </>
      )}
      <p className="footer-hint">Shortcuts: <kbd>n</kbd> new record · <kbd>/</kbd> search · <kbd>Esc</kbd> close</p>
    </div>
  );
}
