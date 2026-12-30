import { DirectoryTab } from "../components/DirectoryTab";
import { GroupsProjectsTab } from "../components/GroupsProjectsTab";
import type { AssignmentGroup, BoardNote, DirectoryMember, ProjectRecord } from "../api";
import { strings } from "../strings";

export function MembersScreen({
  members,
  groups,
  projects,
  notes,
  actorId,
  refreshToken,
  showGroups,
  memberId,
  groupId,
  onReload,
  onOpenMember,
  onOpenGroups,
  onOpenBoard,
}: {
  members: DirectoryMember[];
  groups: AssignmentGroup[];
  projects: ProjectRecord[];
  notes: BoardNote[];
  actorId: string;
  refreshToken: number;
  showGroups: boolean;
  memberId: string | null;
  groupId: string | null;
  onReload: () => Promise<void>;
  onOpenMember: (id: string) => void;
  onOpenGroups: () => void;
  onOpenBoard: (slice: { group?: string; project?: string }) => void;
}) {
  const selected = members.find((member) => member.id === memberId) ?? null;
  return (
    <section className="members-screen">
      <div className="members-toolbar">
        <h1>{strings.members}</h1>
        <div className="sub-tabs">
          <button type="button" className={!showGroups ? "active" : ""} onClick={() => onOpenMember("")}>People and bots</button>
          <button type="button" className={showGroups ? "active" : ""} onClick={onOpenGroups}>Groups</button>
        </div>
      </div>
      {showGroups ? (
        <GroupsProjectsTab
          groups={groups}
          projects={projects}
          notes={notes}
          members={members}
          actorId={actorId}
          onReload={onReload}
          onOpenBoard={onOpenBoard}
        />
      ) : (
        <>
          {selected && <p className="muted">Member {selected.name} (@{selected.handle})</p>}
          {groupId && <p className="muted">Group {groupId}</p>}
          {members.length === 0 && <p className="empty-state">{strings.noMembers}</p>}
          <DirectoryTab members={members} actorId={actorId} refreshToken={refreshToken} onReload={onReload} />
        </>
      )}
    </section>
  );
}
