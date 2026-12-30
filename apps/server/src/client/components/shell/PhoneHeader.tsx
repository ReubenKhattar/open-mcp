import { strings } from "../../strings";
import type { SpaceRecord } from "../../lib/space";
import { SpaceSwitcher } from "./SpaceSwitcher";

export function PhoneHeader({
  title,
  live,
  spaces,
  currentSpaceId,
  showSwitcher,
  onOpenSpaces,
}: {
  title: string;
  live: boolean;
  spaces: SpaceRecord[];
  currentSpaceId: string;
  showSwitcher: boolean;
  onOpenSpaces: () => void;
}) {
  return (
    <header className="phone-header">
      {showSwitcher && (
        <SpaceSwitcher
          compact
          spaces={spaces}
          currentSpaceId={currentSpaceId}
          onSwitch={() => undefined}
          onAddSpace={() => undefined}
          onOpenSheet={onOpenSpaces}
        />
      )}
      <h1>{title}</h1>
      <span className={`live-chip ${live ? "" : "offline"}`}>{live ? strings.live : strings.reconnecting}</span>
    </header>
  );
}
