import { KeysConnectTab } from "../components/KeysConnectTab";
import type { DirectoryMember } from "../api";
import { strings } from "../strings";

export function ConnectScreen({
  mcpUrl,
  serverName,
  members,
  refreshToken,
  highlightKeyId,
}: {
  mcpUrl: string;
  serverName: string;
  members: DirectoryMember[];
  refreshToken: number;
  highlightKeyId: string | null;
}) {
  return (
    <section className="connect-screen">
      <h1>{strings.connect}</h1>
      {highlightKeyId && <p className="muted">Key {highlightKeyId}</p>}
      <KeysConnectTab mcpUrl={mcpUrl} serverName={serverName} members={members} refreshToken={refreshToken} />
    </section>
  );
}
