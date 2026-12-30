import { strings } from "../../strings";
import type { SpaceRecord } from "../../lib/space";

export function SpaceSwitcher({
  spaces,
  currentSpaceId,
  compact,
  onSwitch,
  onAddSpace,
  onOpenSheet,
}: {
  spaces: SpaceRecord[];
  currentSpaceId: string;
  compact?: boolean;
  onSwitch: (id: string) => void;
  onAddSpace: () => void;
  onOpenSheet?: () => void;
}) {
  const current = spaces.find((space) => space.id === currentSpaceId) ?? spaces[0];
  if (compact) {
    return (
      <button type="button" className="space-switcher compact" onClick={onOpenSheet} aria-label={`Space ${current?.name ?? "Default"}`}>
        {current?.name ?? "Default"}
      </button>
    );
  }
  return (
    <div className="space-switcher">
      <label>
        <span className="sr-only">Space</span>
        <select value={currentSpaceId} onChange={(e) => onSwitch(e.target.value)} aria-label="Space">
          {spaces.map((space) => (
            <option key={space.id} value={space.id}>{space.name}</option>
          ))}
        </select>
      </label>
      <button type="button" className="secondary sm" onClick={onAddSpace}>{strings.addSpace}</button>
    </div>
  );
}
