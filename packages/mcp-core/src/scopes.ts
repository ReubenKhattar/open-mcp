export type KeyAccess = "read" | "write";
export type RestrictionMode = "open" | "deny_all";
export type RequiredScope = "public" | "session" | "read" | "write" | "admin";

export interface KeyScope {
  access: KeyAccess;
  projectIds: string[];
  labelNames: string[];
  restrictionMode: RestrictionMode;
  spaceId: string;
}

export const SCOPE_READ_ONLY = {
  error: "This key is read-only.",
  code: "scope_read_only",
} as const;

export const SCOPE_PROJECT = {
  error: "This key cannot access that project.",
  code: "scope_project",
} as const;

export const SCOPE_LABEL = {
  error: "This key cannot access that label.",
  code: "scope_label",
} as const;

export const ADMIN_REQUIRED = {
  error: "This action requires admin.",
  code: "admin_required",
} as const;

export const NOT_FOUND = {
  error: "not_found",
  code: "not_found",
} as const;

export const MCP_SCOPE_ERROR = -32003;
export const MCP_NOT_FOUND = -32004;

export class ScopeError extends Error {
  readonly status: number;
  readonly code: string;
  readonly rpcCode: number;

  constructor(body: { error: string; code: string }, status = 403, rpcCode = MCP_SCOPE_ERROR) {
    super(body.error);
    this.name = "ScopeError";
    this.status = status;
    this.code = body.code;
    this.rpcCode = rpcCode;
  }

  toRestBody(): { error: string; code: string } {
    return { error: this.message, code: this.code };
  }
}

export function parseJsonStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))];
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) return parseJsonStringArray(parsed);
    } catch {
      return parseJsonStringArray(value.split(","));
    }
  }
  return [];
}

export function serializeJsonStringArray(values: unknown): string {
  return JSON.stringify(parseJsonStringArray(values));
}

export function defaultKeyScope(spaceId: string): KeyScope {
  return {
    access: "write",
    projectIds: [],
    labelNames: [],
    restrictionMode: "open",
    spaceId,
  };
}

const REST_SCOPES: Record<string, RequiredScope> = {
  "GET /api/health": "public",
  "GET /api/config": "public",
  "POST /api/auth/login": "public",
  "POST /api/auth/logout": "public",
  "POST /api/auth/setup-code": "public",
  "POST /api/auth/passkey/login/options": "public",
  "POST /api/auth/passkey/login": "public",
  "GET /oauth/authorize": "public",
  "POST /oauth/authorize": "public",
  "POST /oauth/token": "public",
  "POST /oauth/register": "public",
  "GET /.well-known/oauth-protected-resource": "public",
  "GET /.well-known/oauth-authorization-server": "public",
  "POST /api/auth/password": "session",
  "POST /api/auth/passkey/register/options": "session",
  "POST /api/auth/passkey/register": "session",
  "GET /api/first-run": "session",
  "PATCH /api/first-run": "session",
  "GET /api/board": "read",
  "GET /api/board/:id": "read",
  "GET /api/board/:id/activity": "read",
  "GET /api/board/:id/links": "read",
  "GET /api/board/:id/subtasks": "read",
  "GET /api/directory": "read",
  "GET /api/groups": "read",
  "GET /api/groups/:id/members": "read",
  "GET /api/projects": "read",
  "GET /api/labels": "read",
  "GET /api/changes": "read",
  "GET /api/settings": "admin",
  "GET /api/events": "read",
  "POST /api/board": "write",
  "PATCH /api/board/:id": "write",
  "POST /api/board/:id/comment": "write",
  "POST /api/board/:id/reopen": "write",
  "POST /api/board/:id/links": "write",
  "POST /api/board/:id/unlink": "write",
  "POST /api/board/:id/trash": "write",
  "POST /api/board/:id/restore": "write",
  "POST /api/board/bulk": "write",
  "GET /api/keys": "admin",
  "POST /api/keys": "admin",
  "PATCH /api/keys/:id": "admin",
  "POST /api/keys/:id/revoke": "admin",
  "DELETE /api/keys/:id": "admin",
  "POST /api/keys/:id/rotate": "admin",
  "POST /api/connect/test": "admin",
  "GET /api/directory/:id/delete-preview": "admin",
  "POST /api/directory": "admin",
  "PATCH /api/directory/:id": "admin",
  "DELETE /api/directory/:id": "admin",
  "POST /api/directory/owner": "admin",
  "POST /api/directory/:id/ping": "admin",
  "POST /api/groups": "admin",
  "PATCH /api/groups/:id": "admin",
  "DELETE /api/groups/:id": "admin",
  "POST /api/groups/:id/members": "admin",
  "DELETE /api/groups/:id/members/:memberId": "admin",
  "POST /api/projects": "admin",
  "PATCH /api/projects/:id": "admin",
  "POST /api/projects/:id/archive": "admin",
  "POST /api/projects/:id/restore": "admin",
  "POST /api/labels": "admin",
  "PATCH /api/labels/:name": "admin",
  "DELETE /api/labels/:name": "admin",
  "POST /api/hooks": "admin",
  "PATCH /api/hooks/:id": "admin",
  "DELETE /api/hooks/:id": "admin",
  "POST /api/webhooks/deliveries/:id/retry": "admin",
  "POST /api/webhooks/deliveries/replay-failed": "admin",
  "PATCH /api/settings": "admin",
  "POST /api/webhooks/revoke-grandfathered-lan-http": "admin",
  "GET /api/spaces": "admin",
  "POST /api/spaces": "admin",
  "PATCH /api/spaces/:id": "admin",
  "GET /api/spaces/:id/delete-preview": "admin",
  "DELETE /api/spaces/:id": "admin",
  "GET /api/backups": "admin",
  "POST /api/backups": "admin",
  "GET /api/backups/:id/download": "admin",
  "POST /api/backups/:id/restore": "admin",
  "POST /api/backups/:id/restore-cancel": "admin",
  "DELETE /api/backups/:id": "admin",
  "POST /api/backups/upload": "admin",
  "POST /api/board/:id/copy": "admin",
  "POST /api/board/reset": "admin",
  "GET /api/sessions": "admin",
  "DELETE /api/sessions": "admin",
  "DELETE /api/sessions/:id": "admin",
  "GET /api/board/export": "admin",
  "POST /api/board/import": "admin",
  "DELETE /api/board/:id": "admin",
  "GET /api/audit": "admin",
  "GET /api/allowed-hosts": "admin",
  "POST /api/allowed-hosts": "admin",
  "PATCH /api/public-url": "admin",
  "GET /oauth-consent.css": "public",
  "GET /api/webhooks/deliveries": "admin",
  "GET /api/hooks": "admin",
  "POST /api/directory/:id/test-webhook": "admin",
  "POST /api/groups/:id/test-webhook": "admin",
  "POST /api/hooks/:id/test": "admin",
  "POST /api/board/sweep-overdue": "admin",
};

const MCP_SCOPES: Record<string, RequiredScope> = {
  echo_text: "write",
  list_directory: "read",
  list_groups: "read",
  list_group_members: "read",
  list_projects: "read",
  list_notes: "read",
  get_note: "read",
  read_note: "read",
  search_notes: "read",
  recall: "read",
  briefing: "read",
  open_tasks: "read",
  pickup: "read",
  list_activity: "read",
  list_record_links: "read",
  list_subtasks: "read",
  list_changes: "read",
  get_settings: "admin",
  create_note: "write",
  update_note: "write",
  append_to_note: "write",
  add_to_named_note: "write",
  capture: "write",
  leave_handoff: "write",
  claim: "write",
  complete: "write",
  reopen_note: "write",
  add_comment: "write",
  set_project: "write",
  set_tags: "write",
  add_watcher: "write",
  remove_watcher: "write",
  link_records: "write",
  unlink_records: "write",
  delete_note: "write",
  restore_note: "write",
  bulk_update_notes: "write",
  open_daily_note: "write",
  export_board: "admin",
  import_board: "admin",
  purge_note: "admin",
  list_admin_audit: "admin",
  list_webhook_deliveries: "admin",
  list_global_webhooks: "admin",
  preview_delete_directory_member: "admin",
  test_directory_webhook: "admin",
  test_group_webhook: "admin",
  test_global_webhook: "admin",
  sweep_overdue: "admin",
  create_directory_member: "admin",
  update_directory_member: "admin",
  delete_directory_member: "admin",
  create_group: "admin",
  update_group: "admin",
  delete_group: "admin",
  add_group_member: "admin",
  remove_group_member: "admin",
  create_project: "admin",
  update_project: "admin",
  archive_project: "admin",
  restore_project: "admin",
  create_label: "admin",
  rename_label: "admin",
  delete_label: "admin",
  create_global_webhook: "admin",
  update_global_webhook: "admin",
  delete_global_webhook: "admin",
  retry_webhook_delivery: "admin",
  replay_failed_webhook_deliveries: "admin",
  revoke_grandfathered_lan_http: "admin",
  update_settings: "admin",
  create_api_key: "admin",
  update_api_key: "admin",
  revoke_api_key: "admin",
  delete_api_key: "admin",
  rotate_api_key: "admin",
  list_spaces: "admin",
  create_space: "admin",
  update_space: "admin",
  delete_space: "admin",
  preview_delete_space: "admin",
  list_backups: "admin",
  create_backup: "admin",
  restore_backup: "admin",
  delete_backup: "admin",
};

function patternToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "[^/]+");
  return new RegExp(`^${escaped}$`);
}

const REST_MATCHERS = Object.entries(REST_SCOPES).map(([key, scope]) => {
  const space = key.indexOf(" ");
  return {
    method: key.slice(0, space),
    regex: patternToRegex(key.slice(space + 1)),
    scope,
    key,
  };
});

export function restScopeFor(method: string, path: string): RequiredScope | null {
  const verb = method.toUpperCase();
  const exact = REST_SCOPES[`${verb} ${path}`];
  if (exact) return exact;
  for (const matcher of REST_MATCHERS) {
    if (matcher.method === verb && matcher.regex.test(path)) return matcher.scope;
  }
  return null;
}

export function mcpScopeFor(tool: string): RequiredScope | null {
  return MCP_SCOPES[tool] ?? null;
}

export function listRestScopeEntries(): string[] {
  return Object.keys(REST_SCOPES);
}

export function listMcpScopeEntries(): string[] {
  return Object.keys(MCP_SCOPES);
}

export function isPublicScope(scope: RequiredScope | null): boolean {
  return scope === "public";
}

export function authorizeScope(input: {
  required: RequiredScope | null;
  admin: boolean;
  key?: KeyScope | null;
}): void {
  if (!input.required) {
    throw new ScopeError(ADMIN_REQUIRED);
  }
  if (input.required === "public") return;
  if (input.admin) return;
  if (input.required === "session") {
    throw new ScopeError(ADMIN_REQUIRED);
  }
  const key = input.key;
  if (!key) {
    throw new ScopeError(ADMIN_REQUIRED);
  }
  if (input.required === "admin") {
    if (key.access === "read") throw new ScopeError(SCOPE_READ_ONLY);
    throw new ScopeError(ADMIN_REQUIRED);
  }
  if (input.required === "write" && key.access !== "write") {
    throw new ScopeError(SCOPE_READ_ONLY);
  }
}

export function keyIsRestricted(scope: KeyScope | null | undefined): boolean {
  if (!scope) return false;
  return scope.restrictionMode === "deny_all" || scope.projectIds.length > 0 || scope.labelNames.length > 0;
}
