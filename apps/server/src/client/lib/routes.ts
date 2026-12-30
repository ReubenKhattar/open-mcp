export const WORK_VIEWS = ["all", "assigned", "opened", "groups", "unassigned", "queue", "overdue", "archived"] as const;
export type WorkView = (typeof WORK_VIEWS)[number];

export const SETTINGS_SECTIONS = [
  "spaces",
  "timezone",
  "public-url",
  "security",
  "network",
  "delivery",
  "hooks",
  "audit",
  "backups",
  "danger",
  "about",
  "first-run",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export type AreaId = "work" | "members" | "connect" | "settings" | "first-run" | "login";

export interface AppRoute {
  area: AreaId;
  workView: WorkView;
  recordId: string | null;
  manage: boolean;
  memberId: string | null;
  groups: boolean;
  groupId: string | null;
  keyId: string | null;
  settingsSection: SettingsSection | null;
  spaceId: string | null;
  spaceSlug: string | null;
  movedNote: "members" | null;
}

export const DEFAULT_ROUTE: AppRoute = {
  area: "work",
  workView: "all",
  recordId: null,
  manage: false,
  memberId: null,
  groups: false,
  groupId: null,
  keyId: null,
  settingsSection: null,
  spaceId: null,
  spaceSlug: null,
  movedNote: null,
};

const OLD_HASH_REDIRECTS: Record<string, string> = {
  "": "/work",
  board: "/work",
  assigned: "/work?view=assigned",
  opened: "/work?view=opened",
  mygroups: "/work?view=groups",
  unassigned: "/work?view=unassigned",
  queue: "/work?view=queue",
  directory: "/members",
  webhooks: "/members",
  groups: "/members/groups",
  keys: "/connect",
};

function splitHash(raw: string): { path: string; query: URLSearchParams } {
  const trimmed = raw.replace(/^#/, "");
  const q = trimmed.indexOf("?");
  const path = (q === -1 ? trimmed : trimmed.slice(0, q)).replace(/\/+$/, "") || "";
  const query = new URLSearchParams(q === -1 ? "" : trimmed.slice(q + 1));
  return { path, query };
}

function isWorkView(value: string | null): value is WorkView {
  return Boolean(value && (WORK_VIEWS as readonly string[]).includes(value));
}

function isSettingsSection(value: string | null): value is SettingsSection {
  return Boolean(value && (SETTINGS_SECTIONS as readonly string[]).includes(value));
}

export function serializeRoute(route: AppRoute): string {
  const params = new URLSearchParams();
  if (route.spaceSlug) params.set("space", route.spaceSlug);
  if (route.area === "work") {
    if (route.manage) return hashWithQuery("/work/manage", params);
    if (route.recordId) return hashWithQuery(`/work/record/${encodeURIComponent(route.recordId)}`, params);
    if (route.workView !== "all") params.set("view", route.workView);
    return hashWithQuery("/work", params);
  }
  if (route.area === "members") {
    if (route.groups && route.groupId) return hashWithQuery(`/members/groups/${encodeURIComponent(route.groupId)}`, params);
    if (route.groups) return hashWithQuery("/members/groups", params);
    if (route.memberId) return hashWithQuery(`/members/${encodeURIComponent(route.memberId)}`, params);
    return hashWithQuery("/members", params);
  }
  if (route.area === "connect") {
    if (route.keyId) params.set("key", route.keyId);
    return hashWithQuery("/connect", params);
  }
  if (route.area === "settings") {
    if (route.spaceId) return hashWithQuery(`/settings/spaces/${encodeURIComponent(route.spaceId)}`, params);
    if (route.settingsSection) return hashWithQuery(`/settings/${route.settingsSection}`, params);
    return hashWithQuery("/settings", params);
  }
  if (route.area === "first-run") return "#/first-run";
  if (route.area === "login") return "#/login";
  return "#/work";
}

function hashWithQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `#${path}?${query}` : `#${path}`;
}

export interface RedirectResult {
  hash: string;
  movedNote: "members" | null;
  redirected: boolean;
}

export function redirectLegacyHash(rawHash: string, firstRunIncomplete: boolean): RedirectResult {
  const raw = rawHash.replace(/^#/, "");
  if (!raw || raw === "/") {
    return { hash: firstRunIncomplete ? "#/first-run" : "#/work", movedNote: null, redirected: firstRunIncomplete };
  }
  if (raw.startsWith("/")) {
    return { hash: rawHash.startsWith("#") ? rawHash : `#${raw}`, movedNote: null, redirected: false };
  }
  const key = raw.split("?")[0]?.toLowerCase() ?? "";
  if (key === "setup") {
    return {
      hash: firstRunIncomplete ? "#/first-run" : "#/settings",
      movedNote: null,
      redirected: true,
    };
  }
  const mapped = OLD_HASH_REDIRECTS[key];
  if (mapped) {
    const movedNote = key === "directory" || key === "webhooks" || key === "groups" ? "members" : null;
    return { hash: `#${mapped}`, movedNote, redirected: true };
  }
  return { hash: "#/work", movedNote: null, redirected: true };
}

export function parseRoute(rawHash: string): AppRoute {
  const { path, query } = splitHash(rawHash.startsWith("#") ? rawHash : `#${rawHash}`);
  const route: AppRoute = {
    ...DEFAULT_ROUTE,
    spaceSlug: query.get("space"),
    keyId: query.get("key"),
  };
  const parts = path.replace(/^\//, "").split("/").filter(Boolean);
  const head = parts[0] ?? "work";

  if (head === "work") {
    route.area = "work";
    const view = query.get("view");
    route.workView = isWorkView(view) ? view : "all";
    if (parts[1] === "manage") route.manage = true;
    if (parts[1] === "record" && parts[2]) route.recordId = decodeURIComponent(parts[2]);
    return route;
  }
  if (head === "members") {
    route.area = "members";
    if (parts[1] === "groups") {
      route.groups = true;
      if (parts[2]) route.groupId = decodeURIComponent(parts[2]);
      return route;
    }
    if (parts[1]) route.memberId = decodeURIComponent(parts[1]);
    return route;
  }
  if (head === "connect") {
    route.area = "connect";
    return route;
  }
  if (head === "settings") {
    route.area = "settings";
    if (parts[1] === "spaces" && parts[2]) {
      route.spaceId = decodeURIComponent(parts[2]);
      route.settingsSection = "spaces";
      return route;
    }
    if (isSettingsSection(parts[1] ?? null)) route.settingsSection = parts[1] as SettingsSection;
    return route;
  }
  if (head === "first-run") {
    route.area = "first-run";
    return route;
  }
  if (head === "login") {
    route.area = "login";
    return route;
  }
  return { ...DEFAULT_ROUTE, spaceSlug: route.spaceSlug };
}

export function applyHashRedirect(firstRunIncomplete: boolean): { route: AppRoute; movedNote: "members" | null } {
  const current = window.location.hash || "";
  const redirect = redirectLegacyHash(current, firstRunIncomplete);
  if (redirect.redirected && window.location.hash !== redirect.hash) {
    window.history.replaceState(null, "", redirect.hash);
  }
  const route = parseRoute(redirect.redirected ? redirect.hash : current || "#/work");
  return { route, movedNote: redirect.movedNote };
}

export function writeRoute(route: AppRoute, mode: "push" | "replace" = "replace"): void {
  const hash = serializeRoute(route);
  if (window.location.hash === hash) return;
  if (mode === "push") window.history.pushState(null, "", hash);
  else window.history.replaceState(null, "", hash);
}

export const MOVED_NOTE_KEY = "open-mcp-moved-members-note";
