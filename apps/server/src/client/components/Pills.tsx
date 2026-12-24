import {
  AlertTriangle,
  CheckCircle2,
  CircleDot,
  ClipboardList,
  Flag,
  FolderKanban,
  Handshake,
  StickyNote,
  Users,
} from "lucide-react";
import type { NoteKind, NotePriority } from "../api";
import { kindLabel, priorityLabel, statusLabel, type DisplayStatus } from "../lib/display";

export function KindIcon({ kind, size = 14 }: { kind: NoteKind; size?: number }) {
  if (kind === "handoff") return <Handshake size={size} />;
  if (kind === "task") return <ClipboardList size={size} />;
  return <StickyNote size={size} />;
}

export function KindPill({
  kind,
  onClick,
}: {
  kind: NoteKind;
  onClick?: () => void;
}) {
  return (
    <button type="button" className="pill accent" onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      <KindIcon kind={kind} size={12} />
      {kindLabel(kind)}
    </button>
  );
}

export function StatusPill({
  status,
  onClick,
}: {
  status: DisplayStatus;
  onClick?: () => void;
}) {
  const cls = status === "done" ? "ok" : status === "in_progress" ? "warn" : status === "blocked" ? "danger" : "info";
  const Icon = status === "done" ? CheckCircle2 : status === "in_progress" ? CircleDot : AlertTriangle;
  return (
    <button type="button" className={`pill ${cls}`} onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      <Icon size={12} />
      {statusLabel(status)}
    </button>
  );
}

export function PriorityPill({
  priority,
  onClick,
}: {
  priority: NotePriority | string;
  onClick?: () => void;
}) {
  const value = (priority || "normal") as NotePriority;
  const cls = value === "critical" ? "critical" : value === "high" ? "danger" : value === "low" ? "" : "warn";
  return (
    <button type="button" className={`pill ${cls}`} onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      <Flag size={12} />
      {priorityLabel(value)}
    </button>
  );
}

export function ProjectPill({ name, onClick }: { name: string; onClick?: () => void }) {
  return (
    <button type="button" className="pill accent" onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      <FolderKanban size={12} />
      {name || "Inbox"}
    </button>
  );
}

export function GroupPill({ name, onClick }: { name: string; onClick?: () => void }) {
  if (!name) return <span className="muted">—</span>;
  return (
    <button type="button" className="pill" onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      <Users size={12} />
      {name}
    </button>
  );
}

export function MemberPill({
  name,
  kind,
  onClick,
}: {
  name: string;
  kind?: "user" | "bot";
  onClick?: () => void;
}) {
  if (!name) return <span className="muted">Unassigned</span>;
  return (
    <button type="button" className={`pill ${kind === "bot" ? "accent" : ""}`} onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      {name}
    </button>
  );
}
