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
  onAddSpace,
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
  if (!phone) {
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

  return (
    <section className="settings-screen">
      <h1>{strings.settings}</h1>
      <div className="card" id="settings-session">
        <h2>Session</h2>
        <label className="field">
          <span>{strings.actingAs}</span>
          <select value={actingAsId} onChange={(e) => onActingAs(e.target.value)} aria-label={strings.actingAs}>
            <option value="">Select me</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>{member.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{strings.theme}</span>
          <select value={theme} onChange={(e) => onTheme(e.target.value as ThemePreference)} aria-label={strings.theme}>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">System</option>
          </select>
        </label>
        {config.authRequired && (
          <button type="button" className="secondary" onClick={onLogout}>{strings.signOut}</button>
        )}
      </div>
      <div className="card" id="settings-spaces">
        <h2>Spaces</h2>
        <ul className="plain-list">
          {spaces.map((space) => (
            <li key={space.id}>{space.name} <span className="muted">{space.slug}</span></li>
          ))}
        </ul>
        <button type="button" onClick={onAddSpace}>{strings.addSpace}</button>
      </div>
      <div className="card" id="settings-about">
        <h2>About</h2>
        <p>{config.serverName} · {config.appName}</p>
        <p className="muted">{config.toolCount} tools · {config.driver}</p>
      </div>
      <div className="card" id="settings-first-run">
        <h2>{strings.firstRun}</h2>
        {firstRunIncomplete ? (
          <button type="button" onClick={onResumeFirstRun}>{strings.resumeFirstRun}</button>
        ) : (
          <button type="button" className="secondary" onClick={onRestartFirstRun}>{strings.restartFirstRun}</button>
        )}
      </div>
      {section && <p className="muted">Section {section}</p>}
    </section>
  );
}
