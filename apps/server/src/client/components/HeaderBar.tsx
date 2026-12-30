import { strings } from "../strings";

export function HeaderBar({
  appTitle,
  title,
  healthy,
  live,
}: {
  appTitle: string;
  title: string;
  healthy: boolean;
  live: boolean;
}) {
  return (
    <header className="topbar desktop-topbar">
      <div className="breadcrumb">
        <span>{appTitle}</span>
        <span>/</span>
        <strong>{title}</strong>
      </div>
      <div className="topbar-actions">
        <span className={`health-chip ${healthy ? "" : "down"}`}>
          <span className="status-dot" />
          {healthy ? strings.healthy : strings.offline}
        </span>
        <span
          className={`live-chip ${live ? "" : "offline"}`}
          title={live ? "Live updates connected" : "Live updates reconnecting"}
        >
          <span className="status-dot" />
          {live ? strings.live : strings.reconnecting}
        </span>
      </div>
    </header>
  );
}
