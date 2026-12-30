import { DirectoryTab } from "../components/DirectoryTab";
import { GroupsProjectsTab } from "../components/GroupsProjectsTab";
import { DesktopMembers } from "../components/desktop/DesktopMembers";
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
  phone,
  loading,
  stale,
  onReload,
  onOpenMember,
  onOpenGroups,
  onOpenGroup,
  onOpenBoard,
  onOpenConnect,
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
  phone?: boolean;
  loading?: boolean;
  stale?: boolean;
  onReload: () => Promise<void>;
  onOpenMember: (id: string) => void;
  onOpenGroups: () => void;
  onOpenGroup?: (id: string) => void;
  onOpenBoard: (slice: { group?: string; project?: string }) => void;
  onOpenConnect?: (keyId?: string) => void;
}) {
  return (
    <section className="members-screen">
      <div className="members-toolbar">
        <h1>{strings.members}</h1>
        <div className="sub-tabs">
          <button type="button" className={!showGroups ? "active" : ""} onClick={() => onOpenMember("")}>{strings.peopleAndBots}</button>
          <button type="button" className={showGroups ? "active" : ""} onClick={onOpenGroups}>{strings.groups}</button>
        </div>
      </div>
      {phone && !memberId ? (
        showGroups ? (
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
            {members.length === 0 && <p className="empty-state">{strings.noMembers}</p>}
            <DirectoryTab members={members} actorId={actorId} refreshToken={refreshToken} onReload={onReload} />
          </>
        )
      ) : (
        <DesktopMembers
          members={members}
          groups={groups}
          notes={notes}
          actorId={actorId}
          memberId={memberId}
          groupId={groupId}
          showGroups={showGroups}
          loading={Boolean(loading)}
          stale={Boolean(stale)}
          onReload={onReload}
          onOpenMember={onOpenMember}
          onOpenGroups={onOpenGroups}
          onOpenGroup={onOpenGroup ?? (() => undefined)}
          onOpenBoard={onOpenBoard}
          onOpenConnect={onOpenConnect ?? (() => undefined)}
        />
      )}
    </section>
  );
}
