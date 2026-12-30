import { KeysConnectTab } from "../components/KeysConnectTab";
import { DesktopConnect } from "../components/desktop/DesktopConnect";
import type { DirectoryMember, ProjectRecord } from "../api";
import { strings } from "../strings";

export function ConnectScreen({
  mcpUrl,
  serverName,
  publicUrl,
  members,
  projects,
  refreshToken,
  highlightKeyId,
  phone,
}: {
  mcpUrl: string;
  serverName: string;
  publicUrl?: string;
  members: DirectoryMember[];
  projects?: ProjectRecord[];
  refreshToken: number;
  highlightKeyId: string | null;
  phone?: boolean;
}) {
  return (
    <section className="connect-screen">
      <h1>{strings.connect}</h1>
      {phone ? (
        <KeysConnectTab mcpUrl={mcpUrl} serverName={serverName} members={members} refreshToken={refreshToken} />
      ) : (
        <DesktopConnect
          mcpUrl={mcpUrl}
          serverName={serverName}
          publicUrl={publicUrl ?? ""}
          members={members}
          projects={projects ?? []}
          refreshToken={refreshToken}
          highlightKeyId={highlightKeyId}
        />
      )}
    </section>
  );
}
