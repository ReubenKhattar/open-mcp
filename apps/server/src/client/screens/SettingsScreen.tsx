import type { AppConfig, DirectoryMember } from "../api";
import { DesktopSettings } from "../components/desktop/DesktopSettings";
import type { SpaceRecord } from "../lib/space";
import type { ThemePreference } from "../lib/theme";
import { strings } from "../strings";

export function SettingsScreen({
  config,
  members,
  spaces,
  actingAsId,
  theme,
  section,
  spaceDetailId,
  firstRunIncomplete,
  phone,
  onActingAs,
  onTheme,
  onLogout,
  onSpacesChanged,
  onResumeFirstRun,
  onRestartFirstRun,
}: {
  config: AppConfig;
  members: DirectoryMember[];
  spaces: SpaceRecord[];
  actingAsId: string;
  theme: ThemePreference;
  section: string | null;
  spaceDetailId?: string | null;
  firstRunIncomplete: boolean;
  phone?: boolean;
  onActingAs: (id: string) => void;
  onTheme: (theme: ThemePreference) => void;
  onLogout: () => void;
  onAddSpace: () => void;
  onSpacesChanged?: () => Promise<void>;
  onResumeFirstRun: () => void;
  onRestartFirstRun: () => void;
}) {
  return (
    <section className="settings-screen">
      <h1>{strings.settings}</h1>
      <DesktopSettings
        config={config}
        members={members}
        spaces={spaces}
        actingAsId={actingAsId}
        theme={theme}
        section={section}
        spaceDetailId={spaceDetailId ?? null}
        firstRunIncomplete={firstRunIncomplete}
        phone={phone}
        onActingAs={onActingAs}
        onTheme={onTheme}
        onLogout={onLogout}
        onSpacesChanged={onSpacesChanged ?? (async () => undefined)}
        onResumeFirstRun={onResumeFirstRun}
        onRestartFirstRun={onRestartFirstRun}
      />
    </section>
  );
}
