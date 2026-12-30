import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  ApiKeyStore,
  AuthRateLimiter,
  authorizationServerMetadata,
  CORE_MIGRATIONS,
  createDbClient,
  createMcpHttpHandler,
  mcpCorsHeaders,
  McpToolRegistry,
  OAuthStore,
  protectedResourceMetadata,
  publicOriginFromRequest,
  backupDir,
  denylistMirrorWarning,
  BackupManager,
  BACKUP_UPLOAD_MAX_BYTES,
  createBackupToolModule,
  BackupError,
  RestoreConflictError,
  flushMirrorQueue,
  prepareDatabase,
  resolveStateDir,
  resolveSpaceRef,
  listSpaces,
  isBoardWideApiPath,
  runWithSpace,
  runWithSpaceLookupCache,
  DEFAULT_SPACE_ID,
  currentSpaceId,
  sha256Hex,
  timingSafeEqualStr,
  authorizeScope,
  restScopeFor,
  ScopeError,
  writeAdminAudit,
  AdminStore,
  boardHasExistingData,
  ensureInstallMarkers,
  registerAllowedHostFromUrl,
  validateNewAdminPassword,
  type DbClient,
  type KeyScope,
} from "@open-mcp/core";
import {
  createNotesToolModule,
  NOTES_MIGRATIONS,
  ImportValidationError,
  NotesStore,
  parseVersionValue,
  applyCreateDefaults,
  assertMoveAllowed,
  assertNoteVisible,
  noteVisible,
  redactConflictPayload,
  redactDeliveryPayloadJson,
  redactNoteGraph,
  redactVisibleNotes,
  visibleNoteIds,
  isVersionConflictError,
} from "@open-mcp/tools-notes";
import { AdminAuthLimiter, adminClientIp, socketRemoteAddress } from "./admin-rate-limit.js";
import { isLoopbackHost as hostIsLoopback, loadConfig, type ServerConfig } from "./config.js";
import { ChangeBus } from "./events.js";
import { BOARD_RESET_CONFIRM, DEFAULT_SPACE_NAME, cancelDeliveriesForReset, resetBoardSpace, resetWholeBoard } from "./board-reset.js";
import { runConnectTest } from "./connect-test.js";
import { ensureFirstRunState, readFirstRunState, resetFirstRunRequested, resetFirstRunState, updateFirstRunState } from "./first-run.js";
import { blocksOpenAdminFallback, presentedWellFormedOmcpBearer } from "./open-admin-credentials.js";
import { expectedVersionFrom, setEtag, storeError, versionConflict, versionRequired } from "./versions.js";
import {
  allowedOriginForHost,
  buildAllowedOrigins,
  cookieShouldBeSecure,
  hasRegisteredPublicHost,
  hostnameFromUrl,
  parseAllowedHostInput,
  stripHostPort,
  isLocalRequest,
  isLoopbackAddress,
  originAllowed,
  originMatchesRequestHost,
  requestHostHeader,
  secFetchSiteAllowed,
  type AllowedOrigin,
} from "./request-security.js";

export interface OpenMcpAppInstance {
  app: Hono;
  db: DbClient;
  keyStore: ApiKeyStore;
  oauthStore: OAuthStore;
  notesStore: NotesStore;
  registry: McpToolRegistry;
  bus: ChangeBus;
  adminStore: AdminStore;
  hasUiPassword: boolean;
  openAdminDisabled: boolean;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function createOpenMcpApp(
  overrides: Partial<ServerConfig> & { db?: DbClient; clientDistDir?: string } = {},
): Promise<OpenMcpAppInstance> {
  const config: ServerConfig = { ...loadConfig(), ...overrides };

  const db =
    overrides.db ??
    (await createDbClient({
      databaseUrl: config.databaseUrl,
      pgliteDataDir: config.pgliteDataDir,
    }));

  const stateDir = config.pgliteDataDir === "memory://" && !config.databaseUrl
    ? mkdtempSync(join(tmpdir(), "omcp-state-"))
    : resolveStateDir({
        databaseUrl: config.databaseUrl,
        pgliteDataDir: config.pgliteDataDir,
      });
  await prepareDatabase({
    db,
    migrations: [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS],
    stateDir,
    backupDir: backupDir(stateDir),
    hookKey: config.hookSecret,
    mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR,
  });
  const mirrorCtx = { stateDir, hookKey: config.hookSecret, mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR };
  flushMirrorQueue(mirrorCtx);

  const keyStore = new ApiKeyStore(db, {
    stateDir,
    hookKey: config.hookSecret,
    mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR,
  });
  const oauthStore = new OAuthStore(db);
  const rateLimiter = new AuthRateLimiter();
  const bus = new ChangeBus();
  const notesStore = new NotesStore(db, {
    defaultProject: config.defaultProject,
    hookSecret: config.hookSecret,
    revocation: {
      stateDir,
      hookKey: config.hookSecret,
      mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR,
    },
    globalWebhookUrl: config.globalWebhookUrl,
    publicUrl: config.publicUrl,
    allowLanHttp: config.allowLanHttp,
    revokeGrandfatheredLanHttp: config.revokeGrandfatheredLanHttp,
    onChange: (event) => bus.emit(event.type, event.recordId, event.spaceId, event.spaceSlug),
  });
  const membersBeforeSeed = await notesStore.listMembers();
  const notesBeforeSeed = await notesStore.listAllNotes(true);
  const adminStore = new AdminStore(db);
  await registerAllowedHostFromUrl(adminStore, config.publicUrl);
  if (["1", "true", "yes", "on"].includes(String(process.env.OPEN_MCP_RESET_ALLOWED_HOSTS ?? "").trim().toLowerCase())) {
    await adminStore.clearAllowedHosts();
  }
  await ensureInstallMarkers(adminStore, await boardHasExistingData(db));
  await ensureFirstRunState(db, {
    hadBoardData: membersBeforeSeed.length > 0 || notesBeforeSeed.length > 0,
    passwordConfigured: Boolean(config.adminToken || config.adminPassword),
  });
  if (resetFirstRunRequested()) {
    await resetFirstRunState(db);
    console.warn(
      [
        "[open-mcp] WARNING: OPEN_MCP_RESET_FIRST_RUN is set.",
        "[open-mcp] First run was reset to step one.",
        "[open-mcp] Unset OPEN_MCP_RESET_FIRST_RUN and restart so later starts do not reset first run again.",
      ].join("\n"),
    );
  }
  if (membersBeforeSeed.length === 0) {
    await notesStore.ensureOwnerMember({
      name: process.env.OPEN_MCP_OWNER_NAME?.trim() || "Owner",
      handle: process.env.OPEN_MCP_OWNER_HANDLE?.trim() || undefined,
      role: "Owner",
    });
  }

  const backups = new BackupManager({
    db,
    stateDir,
    backupDir: backupDir(stateDir),
    hookKey: config.hookSecret,
    mirrorDir: process.env.OPEN_MCP_BACKUP_MIRROR_DIR,
    restoreHooks: {
      beginRestore: () => notesStore.beginBackupRestore(),
      endRestore: async (spaceIds) => {
        try {
          for (const spaceId of spaceIds) {
            await notesStore.afterBackupRestore(spaceId);
          }
        } finally {
          notesStore.endBackupRestore();
        }
      },
    },
  });

  const registry = new McpToolRegistry();
  registry.register(createNotesToolModule(notesStore, keyStore));
  registry.register(createBackupToolModule(backups));

  const mcpHandler = createMcpHttpHandler({
    registry,
    keyStore,
    oauthStore,
    rateLimiter,
    serverName: config.serverName,
    serverVersion: "0.1.0",
    publicOrigin: config.publicUrl,
    staticToken: config.staticToken,
    adminToken: config.adminToken || config.adminPassword,
    staticTokenSpace: config.mcpTokenSpace,
    allowQueryToken: config.allowQueryToken,
    trustProxy: config.trustProxy,
  });

  let hasUiPassword = await adminStore.hasUiPassword();
  let openAdminDisabled = await adminStore.isOpenAdminDisabled();
  let installKind = (await adminStore.getSetting("install_kind"))?.trim() || "fresh";
  const persistedHosts = await adminStore.listAllowedHosts();
  let allowedOrigins: AllowedOrigin[] = buildAllowedOrigins({
    publicUrl: config.publicUrl,
    allowedHostsEnv: config.allowedHosts,
    persisted: persistedHosts,
  });

  async function refreshAdminState(): Promise<void> {
    hasUiPassword = await adminStore.hasUiPassword();
    openAdminDisabled = await adminStore.isOpenAdminDisabled();
    installKind = (await adminStore.getSetting("install_kind"))?.trim() || installKind;
    const storedPublicUrl = (await adminStore.getSetting("public_url"))?.trim() || config.publicUrl;
    allowedOrigins = buildAllowedOrigins({
      publicUrl: storedPublicUrl,
      allowedHostsEnv: config.allowedHosts,
      persisted: await adminStore.listAllowedHosts(),
    });
  }

  async function effectivePublicUrl(): Promise<string | undefined> {
    return (await adminStore.getSetting("public_url"))?.trim() || config.publicUrl;
  }

  function normalizePublicUrl(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Public URL must be an absolute http or https URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Public URL must be an absolute http or https URL.");
    }
    if (!parsed.hostname) throw new Error("Public URL must include a host.");
    if (parsed.username || parsed.password) throw new Error("Public URL cannot include credentials.");
    if (parsed.search || parsed.hash) throw new Error("Public URL cannot include a query or fragment.");
    if (parsed.pathname && parsed.pathname !== "/") throw new Error("Public URL cannot include a path.");
    const host = parsed.hostname.toLowerCase();
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "host.docker.internal";
    if (parsed.protocol === "http:" && !loopback) {
      throw new Error("A public host must use https.");
    }
    return `${parsed.protocol}//${parsed.host}`;
  }

  function hostAllowlistPending(): boolean {
    if (installKind !== "upgrade") return false;
    return !hasRegisteredPublicHost({
      publicUrl: config.publicUrl,
      allowedHostsEnv: config.allowedHosts,
      persisted: allowedOrigins,
    });
  }

  function passwordConfigured(): boolean {
    return hasUiPassword || Boolean(config.adminPassword);
  }

  function insecureOpenAdminActive(): boolean {
    return Boolean(config.insecureOpenAdmin) && !openAdminDisabled && !passwordConfigured();
  }

  function adminLockedNow(): boolean {
    return !passwordConfigured() && !config.adminToken && !insecureOpenAdminActive();
  }

  const loginLimiter = new AdminAuthLimiter({
    perIpMaxFailures: config.adminLoginMaxFailures ?? 10,
    globalMaxFailures: config.adminLoginGlobalMaxFailures ?? 30,
    windowMs: config.adminLoginWindowMs ?? 60_000,
  });
  const setupCodeLimiter = new AdminAuthLimiter({
    perIpMaxFailures: config.adminLoginMaxFailures ?? 10,
    globalMaxFailures: config.adminLoginGlobalMaxFailures ?? 30,
    windowMs: config.adminLoginWindowMs ?? 60_000,
  });

  function rateLimited(c: Parameters<Parameters<Hono["use"]>[1]>[0], limiter = loginLimiter) {
    return c.json(
      { error: "Too many login attempts. Try again later.", code: "rate_limited" },
      429,
      { "Retry-After": String(limiter.retryAfterSec()) },
    );
  }

  function clientIp(c: AdminContext): string {
    return adminClientIp(c, Boolean(config.trustProxy));
  }

  function presentedAdminCredential(c: Parameters<Parameters<Hono["use"]>[1]>[0]): boolean {
    const header = c.req.header("authorization") ?? "";
    const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? "";
    const xAdmin = c.req.header("x-admin-token") ?? "";
    return Boolean(bearer || xAdmin);
  }

  if (insecureOpenAdminActive()) {
    console.warn(
      [
        "[open-mcp] WARNING: OPEN_MCP_INSECURE_OPEN_ADMIN is enabled.",
        "[open-mcp] The Board UI and admin API are open to anyone who can reach this port.",
        "[open-mcp] Docker, host.docker.internal, and reverse proxies such as Tailscale Serve can reach a loopback bind.",
        "[open-mcp] Set an admin password from the Board UI, or set ADMIN_PASSWORD, then unset OPEN_MCP_INSECURE_OPEN_ADMIN.",
      ].join("\n"),
    );
  } else if (adminLockedNow()) {
    console.warn(
      "[open-mcp] Admin UI and API are locked because no UI password, ADMIN_PASSWORD, or ADMIN_TOKEN is set. Set a password locally, use a setup code, or run pnpm run setup.",
    );
  }
  if (hostAllowlistPending()) {
    console.warn(
      [
        "[open-mcp] WARNING: this upgrade has no registered Public URL or tailnet host.",
        "[open-mcp] Host allowlist checks are off until a non-loopback host is registered.",
        "[open-mcp] Run pnpm run setup -- --base-url https://<tailnet-host> or set OPEN_MCP_BASE_URL, then restart.",
      ].join("\n"),
    );
  }

  function secretsMatch(provided: string, expected: string): boolean {
    if (!provided || !expected) return false;
    return timingSafeEqualStr(sha256Hex(provided), sha256Hex(expected));
  }

  type AdminContext = Parameters<Parameters<Hono["use"]>[1]>[0];

  function machineCredential(c: AdminContext): string {
    const header = c.req.header("authorization") ?? "";
    const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? "";
    return bearer || (c.req.header("x-admin-token") ?? "");
  }

  function presentedApiKeyToken(c: AdminContext): string {
    const presented = machineCredential(c);
    if (presented.startsWith("omcp_")) return presented;
    const headerKey = (c.req.header("x-api-key") ?? "").trim();
    if (headerKey.startsWith("omcp_")) return headerKey;
    return "";
  }

  function machineAuthorized(c: AdminContext): boolean {
    const presented = machineCredential(c);
    if (!presented) return false;
    if (presented.startsWith("omcp_")) return false;
    if (config.adminToken && secretsMatch(presented, config.adminToken)) return true;
    // Existing installs and tests still send ADMIN_PASSWORD as a machine bearer.
    if (!hasUiPassword && config.adminPassword && secretsMatch(presented, config.adminPassword)) return true;
    return false;
  }

  function apiKeyFrom(c: AdminContext): { id: string; memberId: string | null; spaceId: string } | undefined {
    return (c as unknown as { get: (key: string) => unknown }).get("apiKey") as
      | { id: string; memberId: string | null; spaceId: string }
      | undefined;
  }

  function isKeyRecordRoute(method: string, path: string): boolean {
    const verb = method.toUpperCase();
    if (path === "/api/events" || path === "/api/changes" || path === "/api/settings") return verb === "GET";
    if (path === "/api/directory" || path === "/api/groups" || path === "/api/projects" || path === "/api/labels") {
      return verb === "GET";
    }
    if (path.startsWith("/api/groups/") && path.endsWith("/members")) return verb === "GET";
    if (path === "/api/board" || path.startsWith("/api/board/")) {
      if (path === "/api/board/export" || path === "/api/board/import" || path === "/api/board/reset") return false;
      if (path === "/api/board/sweep-overdue") return false;
      return verb === "GET" || verb === "POST" || verb === "PATCH";
    }
    return false;
  }

  async function actorOverrideDenied(
    c: AdminContext,
    body: Record<string, unknown>,
  ): Promise<Response | null> {
    const key = apiKeyFrom(c);
    if (!key?.memberId) return null;
    const actorId = String(body.actorId ?? body.actor_id ?? "").trim();
    const actorHandle = String(body.actorHandle ?? body.actor_handle ?? "").trim();
    const actor = String(body.actor ?? "").trim();
    if (!actorId && !actorHandle && !actor) return null;
    const member = await notesStore.findMember(actorId || actorHandle || actor);
    if (member?.id === key.memberId) return null;
    return c.json({
      error: "This key cannot act as another member.",
      code: "actor_override_forbidden",
    }, 403);
  }

  function bindBoundKeyActor(c: AdminContext, body: Record<string, unknown>): void {
    const key = apiKeyFrom(c);
    if (key?.memberId && !body.actorId && !body.actor_id && !body.actor && !body.actorHandle && !body.actor_handle) {
      body.actor_id = key.memberId;
    }
  }

  function invalidInput(c: AdminContext, field: string) {
    return c.json({ error: `${field} must be a string.`, code: "invalid_input" }, 400);
  }

  function invalidBoolean(c: AdminContext, field: string) {
    return c.json({ error: `${field} must be a boolean.`, code: "invalid_input" }, 400);
  }

  function readOptionalString(value: unknown): string | undefined | null {
    if (value === undefined) return undefined;
    if (value === null) return undefined;
    if (typeof value !== "string") return null;
    return value;
  }

  function requestSchemeConflict(c: AdminContext, host: string, https: boolean): boolean {
    const requestHost = stripHostPort(currentHost(c));
    const originHeader = c.req.header("origin") ?? "";
    let originHost = "";
    let originHttps: boolean | undefined;
    try {
      if (originHeader) {
        const originUrl = new URL(originHeader);
        originHost = originUrl.hostname.toLowerCase();
        originHttps = originUrl.protocol === "https:";
      }
    } catch {
      originHost = "";
    }
    const currentListed = allowedOriginForHost(currentHost(c), allowedOrigins);
    const requestHttps = currentListed?.https ?? originHttps;
    return (
      (host === requestHost && requestHttps !== undefined && https !== requestHttps) ||
      (Boolean(originHost) && host === originHost && originHttps !== undefined && https !== originHttps)
    );
  }

  function schemeConflictResponse(c: AdminContext) {
    return c.json({
      error: "Refusing to change the http/https scheme of the host serving this request. That change would lock out same-origin writes, including the write that would undo it.",
      code: "host_scheme_conflict",
    }, 409);
  }

  function notFound(c: Parameters<Parameters<Hono["use"]>[1]>[0]) {
    return c.json({ error: "not_found", code: "not_found" }, 404);
  }

  async function noteInSpace(id: string) {
    return notesStore.getNoteById(id);
  }

  async function foreignNoteRefs(body: Record<string, unknown>): Promise<boolean> {
    const refs = [
      body.assignedToId ?? body.assigned_to_id,
      body.assignedTo ?? body.assigned_to,
      body.callerId ?? body.caller_id,
      body.caller,
    ]
      .map((value) => (value == null ? "" : String(value).trim()))
      .filter(Boolean);
    const watch = body.watchList ?? body.watch_list;
    if (Array.isArray(watch)) refs.push(...watch.map((value) => String(value).trim()).filter(Boolean));
    for (const ref of refs) {
      if (!(await notesStore.findMember(ref))) return true;
    }
    const claimed = body.claimedBy ?? body.claimed_by;
    if (claimed != null && String(claimed).trim()) {
      const value = String(claimed).trim();
      if (!(await notesStore.findMember(value)) && (await notesStore.memberExistsAnywhere(value))) return true;
    }
    return false;
  }

  function routeError(
    c: Parameters<Parameters<Hono["use"]>[1]>[0],
    err: unknown,
    fallback: string,
    status: 400 | 404 = 400,
  ) {
    if (err instanceof ScopeError) return c.json(err.toRestBody(), err.status as 403 | 404);
    const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
    if (code === "not_found" || code === "23503") return notFound(c);
    console.error(fallback, err);
    return c.json({ error: fallback, code: "request_failed" }, status);
  }

  async function sessionFromRequest(c: AdminContext) {
    const cookie = getCookie(c, "omcp_admin") ?? "";
    if (!cookie) return null;
    return adminStore.findValidSession(cookie);
  }

  async function isAdminAuthorized(c: AdminContext): Promise<boolean> {
    await refreshAdminState();
    // Credential-like material never falls back to open admin.
    if (blocksOpenAdminFallback(c.req.raw)) return false;
    if (presentedWellFormedOmcpBearer(c.req.header("authorization"))) return false;
    if (presentedApiKeyToken(c)) return false;
    if (insecureOpenAdminActive()) return true;
    if (machineCredential(c)) {
      // A presented machine credential must be valid. Do not fall through to the cookie.
      return machineAuthorized(c);
    }
    if (insecureOpenAdminActive()) return true;
    return Boolean(await sessionFromRequest(c));
  }

  function adminDenied(c: AdminContext) {
    if (adminLockedNow()) {
      return c.json({
        error: "Admin is locked",
        message: "Set ADMIN_PASSWORD or ADMIN_TOKEN, or re-run pnpm run setup, then restart the server.",
      }, 403);
    }
    return c.json({ error: "Unauthorized" }, 401);
  }

  function currentHost(c: AdminContext): string {
    const headerHost = requestHostHeader(
      (name) => c.req.header(name),
      Boolean(config.trustProxy),
      socketRemoteAddress(c),
    );
    if (headerHost) return headerHost;
    try {
      return new URL(c.req.url).host;
    } catch {
      return "";
    }
  }

  function localRequest(c: AdminContext): boolean {
    return isLocalRequest({
      socketAddress: socketRemoteAddress(c),
      hostHeader: c.req.header("host"),
      header: (name) => c.req.header(name),
    });
  }

  function cookieOptions(c: AdminContext, maxAge: number) {
    return {
      httpOnly: true,
      sameSite: "Lax" as const,
      path: "/",
      maxAge,
      secure: cookieShouldBeSecure(currentHost(c), allowedOrigins, { allowUnlistedHost: hostAllowlistPending() }),
    };
  }

  async function verifyLoginPassword(password: string): Promise<boolean> {
    await refreshAdminState();
    if (hasUiPassword) return adminStore.verifyUiPassword(password);
    if (config.adminPassword) return secretsMatch(password, config.adminPassword);
    return false;
  }

  async function issueSession(c: AdminContext): Promise<void> {
    const session = await adminStore.createSession({
      userAgent: c.req.header("user-agent") ?? "",
      ttlMs: config.adminSessionTtlMs,
    });
    setCookie(c, "omcp_admin", session.token, cookieOptions(c, Math.floor((config.adminSessionTtlMs ?? 14 * 24 * 60 * 60 * 1000) / 1000)));
  }

  const app = new Hono();

  const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  app.use("*", async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  });

  app.use("*", async (c, next) => {
    await refreshAdminState();
    const host = currentHost(c);
    if (!hostAllowlistPending() && !allowedOriginForHost(host, allowedOrigins)) {
      return c.json({ error: "Host not allowed.", code: "host_not_allowed" }, 400);
    }
    if (config.trustProxy && isLoopbackAddress(socketRemoteAddress(c))) {
      const forwardedHost = c.req.header("x-forwarded-host");
      if (!hostAllowlistPending() && forwardedHost && !allowedOriginForHost(forwardedHost, allowedOrigins)) {
        return c.json({ error: "Host not allowed.", code: "host_not_allowed" }, 400);
      }
    }
    await next();
  });

  app.use("*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      await next();
      return;
    }
    if (!secFetchSiteAllowed(c.req.header("sec-fetch-site"))) {
      return c.json({ error: "Cross-site request blocked.", code: "cross_site_forbidden" }, 403);
    }
    const path = c.req.path;
    if (path === "/oauth/token" || path === "/oauth/register" || path === "/mcp") {
      await next();
      return;
    }
    await refreshAdminState();
    const cookie = getCookie(c, "omcp_admin") ?? "";
    const cookieSession = cookie ? await adminStore.findValidSession(cookie) : null;
    // Skip Origin only for a verified machine credential with no session cookie.
    // A dummy Authorization header must not bypass CSRF on a cookie session.
    if (machineAuthorized(c) && !cookieSession) {
      await next();
      return;
    }
    const presentedKey = presentedApiKeyToken(c);
    if (presentedKey && !cookieSession && await keyStore.verifyToken(presentedKey)) {
      await next();
      return;
    }
    const origin = c.req.header("origin");
    const host = currentHost(c);
    const originOk = hostAllowlistPending()
      ? originMatchesRequestHost(origin, host, { pendingUpgrade: true })
      : originAllowed(origin, host, allowedOrigins);
    if (!originOk) {
      return c.json({ error: "Origin not allowed.", code: "origin_not_allowed" }, 403);
    }
    await next();
  });

  // ---- MCP Endpoint ----
  app.all("/mcp", (c) => mcpHandler(c.req.raw));

  // ---- OAuth 2.1 + PKCE Discovery & Endpoints ----
  app.get("/.well-known/oauth-protected-resource", (c) => {
    const origin = publicOriginFromRequest(c.req.raw, config.publicUrl, Boolean(config.trustProxy));
    return c.json(protectedResourceMetadata(origin), 200, mcpCorsHeaders());
  });

  app.get("/.well-known/oauth-authorization-server", (c) => {
    const origin = publicOriginFromRequest(c.req.raw, config.publicUrl, Boolean(config.trustProxy));
    return c.json(authorizationServerMetadata(origin), 200, mcpCorsHeaders());
  });

  app.options("/oauth/*", () => new Response(null, { status: 204, headers: mcpCorsHeaders() }));

  app.post("/oauth/register", async (c) => {
    try {
      const body = (await c.req.json()) as {
        redirect_uris?: string[];
        client_name?: string;
        token_endpoint_auth_method?: string;
      };
      const client = await oauthStore.registerClient({
        redirectUris: Array.isArray(body.redirect_uris) ? body.redirect_uris : [],
        clientName: body.client_name,
        tokenEndpointAuthMethod: body.token_endpoint_auth_method,
      });
      return c.json(
        {
          client_id: client.clientId,
          client_name: client.clientName,
          redirect_uris: client.redirectUris,
          token_endpoint_auth_method: client.tokenEndpointAuthMethod,
        },
        201,
        mcpCorsHeaders(),
      );
    } catch (err) {
      return c.json(
        { error: "invalid_client_metadata", error_description: err instanceof Error ? err.message : "Invalid request" },
        400,
        mcpCorsHeaders(),
      );
    }
  });

  app.get("/oauth/authorize", async (c) => {
    const clientId = c.req.query("client_id") ?? "";
    const redirectUri = c.req.query("redirect_uri") ?? "";
    const state = c.req.query("state") ?? "";
    const codeChallenge = c.req.query("code_challenge") ?? "";
    const method = c.req.query("code_challenge_method") ?? "S256";

    const client = await oauthStore.getClient(clientId);
    if (!client || !client.redirectUris.includes(redirectUri) || method !== "S256" || !codeChallenge) {
      return c.text("Invalid OAuth authorization request.", 400);
    }

    const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Authorize ${escapeHtml(config.serverName)}</title>
<link rel="stylesheet" href="/oauth-consent.css"></head>
<body><div class="card">
<h2>Authorize MCP Client</h2>
<p><strong>${escapeHtml(client.clientName || client.clientId)}</strong> wants access to <code>${escapeHtml(config.serverName)}</code>.</p>
<p>Space: Default</p>
<form method="POST" action="/oauth/authorize">
<input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
<input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
<input type="hidden" name="state" value="${escapeHtml(state)}" />
<input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
<label>Space<select name="space"><option value="spc_default">Default</option>${(await listSpaces(db)).filter((space) => space.id !== DEFAULT_SPACE_ID).map((space) => `<option value="${escapeHtml(space.id)}">${escapeHtml(space.name)}</option>`).join("")}</select></label>
<label>Label / User ID<input name="user_id" value="workspace-user" required /></label>
${passwordConfigured() || adminLockedNow() ? '<label>Admin Password<input type="password" name="password" required /></label>' : ""}
<button type="submit">Approve Access</button>
</form></div></body></html>`;
    return c.html(html);
  });

  app.post("/oauth/authorize", async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    let body: Record<string, string> = {};
    if (contentType.includes("application/json")) {
      body = (await c.req.json()) as Record<string, string>;
    } else {
      const form = await c.req.parseBody();
      for (const [k, v] of Object.entries(form)) {
        if (typeof v === "string") body[k] = v;
      }
    }

    if (adminLockedNow()) {
      return c.text("Admin is locked. Set an admin password, then retry.", 403);
    }
    if (passwordConfigured()) {
      const ip = clientIp(c);
      const pass = body.password ?? "";
      const passwordOk = Boolean(pass) && await verifyLoginPassword(pass);
      // Password attempts stay throttled even when the password is correct, so a lockout is not an oracle.
      if (loginLimiter.isLimited(ip)) {
        if (!passwordOk) loginLimiter.recordFailure(ip);
        return c.text("Too many login attempts. Try again later.", 429, {
          "Retry-After": String(loginLimiter.retryAfterSec()),
        });
      }
      if (!passwordOk) {
        loginLimiter.recordFailure(ip);
        await adminStore.recordAudit({
          actorType: "admin_session",
          actorLabel: "admin",
          action: "login_failure",
          entityType: "oauth",
          summary: "OAuth authorize password failed.",
        });
        return c.text("Unauthorized", 401);
      }
    } else if (blocksOpenAdminFallback(c.req.raw) || (!(await isAdminAuthorized(c)) && !insecureOpenAdminActive())) {
      return c.text("Unauthorized", 401);
    }

    try {
      const consentSpace = await resolveSpaceRef(db, body.space || DEFAULT_SPACE_ID);
      if (!consentSpace) return c.text("Space not found.", 404);
      const code = await runWithSpace(consentSpace.id, () =>
        oauthStore.createAuthorizationCode({
          clientId: body.client_id ?? "",
          redirectUri: body.redirect_uri ?? "",
          codeChallenge: body.code_challenge ?? "",
          userId: (body.user_id ?? "workspace-user").trim() || "workspace-user",
        }),
      );
      const redirect = new URL(body.redirect_uri);
      redirect.searchParams.set("code", code);
      if (body.state) redirect.searchParams.set("state", body.state);
      return c.redirect(redirect.toString(), 302);
    } catch (err) {
      return c.text(err instanceof Error ? err.message : "Authorization failed", 400);
    }
  });

  app.post("/oauth/token", async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    let body: Record<string, string> = {};
    if (contentType.includes("application/json")) {
      body = (await c.req.json()) as Record<string, string>;
    } else {
      const form = await c.req.parseBody();
      for (const [k, v] of Object.entries(form)) {
        if (typeof v === "string") body[k] = v;
      }
    }

    if (body.grant_type !== "authorization_code") {
      return c.json({ error: "unsupported_grant_type" }, 400, mcpCorsHeaders());
    }

    try {
      const token = await oauthStore.exchangeAuthorizationCode({
        code: body.code ?? "",
        clientId: body.client_id ?? "",
        redirectUri: body.redirect_uri ?? "",
        codeVerifier: body.code_verifier ?? "",
      });
      return c.json(token, 200, mcpCorsHeaders());
    } catch {
      return c.json({ error: "invalid_grant" }, 400, mcpCorsHeaders());
    }
  });

  // ---- Health & Public Config ----
  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      serverName: config.serverName,
      appName: config.appName,
      driver: db.driver,
      tools: registry.listDescriptors().length,
    }),
  );

  app.get("/api/config", async (c) => {
    await refreshAdminState();
    const origin = publicOriginFromRequest(c.req.raw, await effectivePublicUrl(), Boolean(config.trustProxy));
    const grant = await adminStore.findValidGrant(getCookie(c, "omcp_setup") ?? "");
    const local = localRequest(c);
    const locked = adminLockedNow();
    return c.json({
      serverName: config.serverName,
      appName: config.appName,
      publicUrl: origin,
      mcpUrl: `${origin}/mcp`,
      driver: db.driver,
      authRequired: passwordConfigured() || locked,
      authenticated: await isAdminAuthorized(c),
      adminLocked: locked,
      insecureOpenAdmin: insecureOpenAdminActive(),
      hasUiPassword,
      passwordConfigured: passwordConfigured(),
      openAdminDisabled,
      localRequest: local,
      setupCodeRequired: locked && !local,
      canSetPassword: !passwordConfigured() && (local || insecureOpenAdminActive() || Boolean(grant)),
      hostAllowlistPending: hostAllowlistPending(),
      hostAllowlistWarning: hostAllowlistPending()
        ? "Register the tailnet or Public URL host before phones can rely on the Host allowlist. Until then Board accepts any Host on this upgrade."
        : "",
      defaultProject: config.defaultProject,
      toolCount: registry.listDescriptors().length,
      modules: registry.listModules().map((m) => ({
        name: m.name,
        version: m.version ?? "0.1.0",
        description: m.description ?? "",
        toolCount: m.tools.length,
      })),
    });
  });

  app.post("/api/auth/login", async (c) => {
    await refreshAdminState();
    if (adminLockedNow() || !passwordConfigured()) {
      return c.json({
        error: "Admin is locked",
        message: "Set an admin password from a local request or with a setup code.",
      }, 403);
    }
    const ip = clientIp(c);
    const body = (await c.req.json().catch(() => ({}))) as { password?: string };
    const passwordOk = Boolean(body.password) && await verifyLoginPassword(body.password ?? "");
    // A correct password during lockout still returns 429, so login is not an oracle.
    // Recovery is an existing session cookie or ADMIN_TOKEN on admin routes.
    if (loginLimiter.isLimited(ip)) {
      if (!passwordOk) loginLimiter.recordFailure(ip);
      return rateLimited(c);
    }
    if (!passwordOk) {
      loginLimiter.recordFailure(ip);
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorLabel: "admin",
        action: "login_failure",
        entityType: "session",
        summary: "Admin login failed.",
      });
      return c.json({ error: "Invalid credentials" }, 401);
    }
    await issueSession(c);
    await adminStore.recordAudit({
      actorType: "admin_session",
      actorLabel: "admin",
      action: "login",
      entityType: "session",
      summary: "Admin signed in.",
    });
    return c.json({ ok: true });
  });

  app.post("/api/auth/logout", async (c) => {
    const cookie = getCookie(c, "omcp_admin") ?? "";
    if (cookie) await adminStore.deleteSessionByToken(cookie);
    deleteCookie(c, "omcp_admin", { path: "/" });
    await adminStore.recordAudit({
      actorType: "admin_session",
      actorLabel: "admin",
      action: "logout",
      entityType: "session",
      summary: "Admin signed out.",
    });
    return c.json({ ok: true });
  });

  app.post("/api/auth/setup-code", async (c) => {
    await refreshAdminState();
    if (passwordConfigured()) {
      return c.json({ error: "An admin password is already configured." }, 400);
    }
    const ip = clientIp(c);
    const body = (await c.req.json().catch(() => ({}))) as { code?: string };
    if (setupCodeLimiter.isLimited(ip)) {
      setupCodeLimiter.recordFailure(ip);
      return rateLimited(c, setupCodeLimiter);
    }
    const grant = await adminStore.consumeSetupCode(body.code ?? "");
    if (!grant) {
      setupCodeLimiter.recordFailure(ip);
      return c.json({ error: "Invalid or expired setup code." }, 401);
    }
    setCookie(c, "omcp_setup", grant.grantToken, cookieOptions(c, 10 * 60));
    return c.json({ ok: true });
  });

  app.post("/api/auth/password", async (c) => {
    await refreshAdminState();
    const body = (await c.req.json().catch(() => ({}))) as {
      password?: string;
      confirm?: string;
      currentPassword?: string;
    };
    const password = body.password ?? "";
    const confirm = body.confirm ?? "";
    const validation = validateNewAdminPassword(password, confirm);
    if (validation) return c.json({ error: validation }, 400);

    const session = await sessionFromRequest(c);
    if (passwordConfigured() && (hasUiPassword || config.adminPassword)) {
      if (!session) return c.json({ error: "Unauthorized" }, 401);
      const currentOk = await verifyLoginPassword(body.currentPassword ?? "");
      if (!currentOk) return c.json({ error: "Invalid credentials" }, 401);
      await adminStore.changePassword({ currentSessionId: session.id, newPassword: password });
      await refreshAdminState();
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorId: session.id,
        actorLabel: "admin",
        action: "password_change",
        entityType: "admin_password",
        summary: "Admin password changed. Other sessions were signed out.",
      });
      return c.json({ ok: true });
    }

    const grantToken = getCookie(c, "omcp_setup") ?? "";
    const grant = await adminStore.findValidGrant(grantToken);
    const allowed = localRequest(c) || insecureOpenAdminActive() || Boolean(grant);
    if (!allowed) {
      return c.json({ error: "A local request, open admin, or a setup-code grant is required to set the first password." }, 403);
    }
    try {
      const saved = await adminStore.saveFirstPassword({
        password,
        grantToken: grant ? grantToken : undefined,
        userAgent: c.req.header("user-agent") ?? "",
        sessionTtlMs: config.adminSessionTtlMs,
      });
      await refreshAdminState();
      setCookie(c, "omcp_admin", saved.sessionToken, cookieOptions(c, Math.floor((config.adminSessionTtlMs ?? 14 * 24 * 60 * 60 * 1000) / 1000)));
      deleteCookie(c, "omcp_setup", { path: "/" });
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorId: saved.sessionId,
        actorLabel: "admin",
        action: "password_set",
        entityType: "admin_password",
        summary: "Admin password set. Open admin is disabled.",
      });
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to save password" }, 400);
    }
  });

  // ---- Admin API Guard ----
  // Public: /api/health, /api/config, login, logout, setup-code, and first password set.
  app.use("/api/*", async (c, next) => {
    const path = c.req.path;
    if (
      path === "/api/health" ||
      path === "/api/config" ||
      path === "/api/auth/login" ||
      path === "/api/auth/logout" ||
      path === "/api/auth/setup-code" ||
      path === "/api/auth/password"
    ) {
      await next();
      return;
    }
    // Validate the session cookie or admin token before the limiter.
    // A valid credential keeps working during a lockout and is not counted as a failure.
    if (blocksOpenAdminFallback(c.req.raw)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (await isAdminAuthorized(c)) {
      await next();
      return;
    }
    const presented = presentedApiKeyToken(c);
    if (presented) {
      const key = await keyStore.verifyToken(presented);
      if (!key) return c.json({ error: "Unauthorized" }, 401);
      (c as unknown as { set: (k: string, v: unknown) => void }).set("apiKey", key);
      await next();
      return;
    }
    if (!adminLockedNow() && presentedAdminCredential(c)) {
      const ip = clientIp(c);
      if (loginLimiter.isLimited(ip)) {
        loginLimiter.recordFailure(ip);
        return rateLimited(c);
      }
      loginLimiter.recordFailure(ip);
    }
    return adminDenied(c);
  });

  app.use("/api/*", async (c, next) => {
    const path = c.req.path;
    if (path === "/api/health" || path === "/api/config" || path === "/api/auth/login" || path === "/api/auth/logout") {
      await next();
      return;
    }
    const key = (c as unknown as { get: (k: string) => unknown }).get("apiKey") as {
      access?: "read" | "write";
      projectIds?: string[];
      labelNames?: string[];
      restrictionMode?: "open" | "deny_all";
      spaceId?: string;
    } | undefined;
    if (!key) {
      await next();
      return;
    }
    try {
      authorizeScope({
        required: restScopeFor(c.req.method, path),
        admin: false,
        key: {
          access: key.access === "read" ? "read" : "write",
          projectIds: key.projectIds ?? [],
          labelNames: key.labelNames ?? [],
          restrictionMode: key.restrictionMode === "deny_all" ? "deny_all" : "open",
          spaceId: key.spaceId || DEFAULT_SPACE_ID,
        },
      });
    } catch (err) {
      if (err instanceof ScopeError) return c.json(err.toRestBody(), err.status as 403);
      throw err;
    }
    await next();
  });

  function keyScopeOf(key: {
    access?: "read" | "write";
    projectIds?: string[];
    labelNames?: string[];
    restrictionMode?: "open" | "deny_all";
    spaceId?: string;
  } | undefined): KeyScope | null {
    if (!key) return null;
    return {
      access: key.access === "read" ? "read" : "write",
      projectIds: key.projectIds ?? [],
      labelNames: key.labelNames ?? [],
      restrictionMode: key.restrictionMode === "deny_all" ? "deny_all" : "open",
      spaceId: key.spaceId || DEFAULT_SPACE_ID,
    };
  }

  async function visibleNote(c: { get: (key: string) => unknown }, id: string) {
    const note = await notesStore.getNoteById(id);
    const key = (c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0];
    if (!key) return note;
    const projects = await notesStore.listProjects(true);
    try {
      return assertNoteVisible(note, keyScopeOf(key), projects);
    } catch {
      return null;
    }
  }

  async function requireVisibleRefs(c: { get: (key: string) => unknown }, ids: Array<string | undefined>) {
    for (const raw of ids) {
      const id = String(raw ?? "").trim();
      if (!id) continue;
      if (!(await visibleNote(c, id))) return false;
    }
    return true;
  }

  async function redactConflictForRequest(c: { get: (key: string) => unknown }, current: unknown) {
    const key = (c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0];
    if (!key) return current;
    const scope = keyScopeOf(key);
    const projects = await notesStore.listProjects(true);
    const all = await notesStore.listAllNotes(true);
    return redactConflictPayload(current, scope, projects, all);
  }

  async function scopedStoreError(
    c: Parameters<typeof storeError>[0],
    err: unknown,
    fallback: string,
    status: 400 | 404 = 400,
  ) {
    if (isVersionConflictError(err)) {
      return versionConflict(c, await redactConflictForRequest(c, err.current));
    }
    return storeError(c, err, fallback, status);
  }

  async function redactDeliveriesForRequest(
    c: { get: (key: string) => unknown },
    deliveries: Awaited<ReturnType<NotesStore["listDeliveries"]>>,
  ) {
    const key = (c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0];
    if (!key) return deliveries;
    const scope = keyScopeOf(key);
    const projects = await notesStore.listProjects(true);
    const all = await notesStore.listAllNotes(true);
    return deliveries.map((delivery) => ({
      ...delivery,
      payloadJson: redactDeliveryPayloadJson(delivery.payloadJson, scope, projects, all),
    }));
  }

  async function scopedNote(c: { get: (key: string) => unknown }, note: Awaited<ReturnType<NotesStore["getNoteById"]>>) {
    if (!note) return note;
    const key = (c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0];
    if (!key) return note;
    const scope = keyScopeOf(key);
    const projects = await notesStore.listProjects(true);
    const all = await notesStore.listAllNotes(true);
    return redactNoteGraph(note, visibleNoteIds(all, scope, projects), all);
  }

  app.use("/api/*", async (c, next) => {
    await next();
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    if (c.res.status >= 400) return;
    const openAdmin = insecureOpenAdminActive();
    if (!openAdmin && !(await isAdminAuthorized(c))) return;
    const spaceHeader = c.req.header("x-open-mcp-space")?.trim() || "";
    await adminStore.recordAudit({
      spaceId: spaceHeader && spaceHeader !== "board" ? spaceHeader : "board",
      actorType: "admin_session",
      actorLabel: openAdmin ? "open-admin" : "admin",
      action: openAdmin ? "open_admin_mutation" : method.toLowerCase(),
      entityType: "http",
      entityId: c.req.path,
      summary: `${openAdmin ? "Open-admin" : "Admin"} ${method} ${c.req.path}`,
    });
  });

  // PR 8 removes the default-Space adapter. Space-scoped admin calls require X-Open-MCP-Space.
  app.use("/api/*", async (c, next) => {
    const path = c.req.path;
    if (isBoardWideApiPath(path)) {
      await next();
      return;
    }
    // Board reset is install-wide and must not require a Space header.
    // Space export/reset still read X-Open-MCP-Space inside the handler.
    if (path === "/api/board/reset" || path === "/api/board/export") {
      await next();
      return;
    }
    const key = apiKeyFrom(c);
    const header = key?.spaceId || c.req.header("x-open-mcp-space")?.trim() || "";
    if (path === "/api/audit") {
      if (!header || header === "board") {
        await next();
        return;
      }
    } else {
      if (!header) return c.json({ error: "Space required.", code: "space_required" }, 400);
      if (header === "board") {
        return c.json({ error: "not_found", code: "not_found" }, 404);
      }
    }
    // A key stays in its own Space. A mismatched or tampered header is ignored.
    return runWithSpaceLookupCache(async () => {
      const space = await resolveSpaceRef(db, header);
      if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
      c.header("X-Open-MCP-Space", space.id);
      await runWithSpace(space.id, () => next());
    });
  });

  app.get("/api/spaces", async (c) => c.json({ spaces: await listSpaces(db), addSpaceEnabled: true }));

  app.patch("/api/spaces/:id", async (c) => {
    try {
      const space = await resolveSpaceRef(db, c.req.param("id"));
      if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
      const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; slug?: unknown };
      if (body.name !== undefined && typeof body.name !== "string") return invalidInput(c, "name");
      if (body.slug !== undefined && typeof body.slug !== "string") return invalidInput(c, "slug");
      const name = String(body.name ?? space.name).trim();
      const slug = String(body.slug ?? space.slug).trim().toLowerCase();
      if (!name) return c.json({ error: "name is required", code: "invalid_input" }, 400);
      await db.query("update spaces set name = $2, slug = $3, version = version + 1, updated_at = now() where id = $1", [space.id, name, slug || space.slug]);
      return c.json({ space: await resolveSpaceRef(db, space.id) });
    } catch (err) {
      return routeError(c, err, "Could not rename Space");
    }
  });

  app.get("/api/spaces/:id/delete-preview", async (c) => {
    const space = await resolveSpaceRef(db, c.req.param("id"));
    if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
    const spaces = await listSpaces(db);
    return c.json({
      space,
      canDelete: space.id !== DEFAULT_SPACE_ID && spaces.length > 1,
      reason: space.id === DEFAULT_SPACE_ID ? "The default Space cannot be deleted." : spaces.length <= 1 ? "The last Space cannot be deleted." : "",
    });
  });

  app.delete("/api/spaces/:id", async (c) => {
    try {
      const space = await resolveSpaceRef(db, c.req.param("id"));
      if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
      const spaces = await listSpaces(db);
      if (space.id === DEFAULT_SPACE_ID) return c.json({ error: "The default Space cannot be deleted." }, 400);
      if (spaces.length <= 1) return c.json({ error: "The last Space cannot be deleted." }, 400);
      const body = (await c.req.json().catch(() => ({}))) as { confirm?: unknown };
      if (body.confirm !== undefined && typeof body.confirm !== "string") return invalidInput(c, "confirm");
      if (String(body.confirm ?? "") !== space.name) {
        return c.json({ error: `Type ${space.name} to confirm.`, code: "confirm_required" }, 400);
      }
      const { backupDir, usableHookKey, writeBackup } = await import("@open-mcp/core");
      await writeBackup({
        db,
        stateDir,
        backupDir: backupDir(stateDir),
        hookKey: usableHookKey(config.hookSecret),
        reason: "pre_delete",
      });
      const tables = ["record_watchers", "record_links", "record_activities", "webhook_deliveries", "board_change_log", "board_notes", "group_members", "note_hooks", "assignment_groups", "projects", "directory_members", "mcp_key_events", "mcp_keys", "mcp_oauth_tokens", "mcp_oauth_codes"];
      await db.withTransaction(async (tx) => {
        await cancelDeliveriesForReset(notesStore, tx, space.id);
        for (const table of tables) {
          await tx.query(`delete from ${table} where space_id = $1`, [space.id]);
        }
        await tx.query("delete from spaces where id = $1", [space.id]);
      });
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorLabel: "admin",
        action: "space_delete",
        entityType: "space",
        entityId: space.id,
        summary: `Deleted Space ${space.name}.`,
      });
      return c.json({ ok: true, id: space.id });
    } catch (err) {
      return routeError(c, err, "Could not delete Space");
    }
  });

  app.post("/api/spaces", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      if (body.name !== undefined && typeof body.name !== "string") return invalidInput(c, "name");
      if (body.slug !== undefined && typeof body.slug !== "string") return invalidInput(c, "slug");
      const name = String(body.name ?? "").trim();
      const slug = String(body.slug ?? "").trim().toLowerCase();
      if (!name) return c.json({ error: "name is required", code: "invalid_input" }, 400);
      const id = `spc_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const nextSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || id;
      await db.query(
        "insert into spaces (id, name, slug, version) values ($1, $2, $3, 1)",
        [id, name, nextSlug],
      );
      const space = await resolveSpaceRef(db, id);
      return c.json({ space }, 201);
    } catch (err) {
      return routeError(c, err, "Could not add Space");
    }
  });

  app.get("/api/sessions", async (c) => {
    try {
      const sessions = await adminStore.listSessions();
      const current = await sessionFromRequest(c);
      return c.json({
        sessions: sessions.map((session) => ({
          ...session,
          current: session.id === current?.id,
        })),
      });
    } catch (err) {
      console.error("Session list failed", err);
      return c.json({ error: "Could not load sessions.", code: "sessions_failed" }, 400);
    }
  });

  app.delete("/api/sessions", async (c) => {
    try {
      await adminStore.deleteAllSessions();
      deleteCookie(c, "omcp_admin", { path: "/" });
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorLabel: "admin",
        action: "logout",
        entityType: "session",
        summary: "Admin signed out every device.",
      });
      return c.json({ ok: true });
    } catch (err) {
      console.error("Session revoke failed", err);
      return c.json({ error: "Could not sign out sessions.", code: "sessions_failed" }, 400);
    }
  });

  app.delete("/api/sessions/:id", async (c) => {
    try {
      await adminStore.deleteSessionById(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      console.error("Session delete failed", err);
      return c.json({ error: "Could not sign out that session.", code: "sessions_failed" }, 400);
    }
  });

  app.get("/api/events", async (c) => {
    const key = apiKeyFrom(c);
    const requested = key?.spaceId || c.req.header("x-open-mcp-space")?.trim() || "";
    if (!requested) return c.json({ error: "Space required.", code: "space_required" }, 400);
    const space = await resolveSpaceRef(db, requested);
    if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
    const spaceId = space.id;
    const encoder = new TextEncoder();
    let unsubscribe = () => undefined as void;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream({
      start(controller) {
        const send = (payload: unknown, event = "message") => {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`));
        };
        send({ type: "hello", at: new Date().toISOString() }, "hello");
        const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
        unsubscribe = bus.subscribe((change) => {
          if (!change.spaceId || change.spaceId !== spaceId) return;
          if (!scope) {
            send(change, change.type);
            return;
          }
          if (!change.recordId) {
            if (scope.restrictionMode === "deny_all" || scope.projectIds.length > 0 || scope.labelNames.length > 0) return;
            send(change, change.type);
            return;
          }
          void runWithSpace(spaceId, async () => {
            const note = await notesStore.getNoteById(change.recordId!);
            if (!note) return;
            const projects = await notesStore.listProjects(true);
            if (!noteVisible(note, scope, projects)) return;
            send(change, change.type);
          }).catch(() => undefined);
        });
        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: ping\n\n`));
          } catch {
            // Stream already closed.
          }
        }, 15000);
        const abort = () => {
          if (heartbeat) clearInterval(heartbeat);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
        c.req.raw.signal.addEventListener("abort", abort);
      },
      cancel() {
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  // ---- Board API ----
  app.get("/api/board", async (c) => {
    const includeTrashed = c.req.query("includeTrashed") === "true";
    const cursor = c.req.query("cursor") || undefined;
    const limitRaw = c.req.query("limit");
    const paginate = Boolean(cursor || limitRaw);
    const [page, projects, groups, members] = await Promise.all([
      paginate
        ? notesStore.listNotesPage({ includeTrashed, cursor, limit: limitRaw ? Number(limitRaw) : 50 })
        : notesStore.listAllNotes(includeTrashed).then((notes) => ({ notes, nextCursor: null as string | null })),
      notesStore.listProjects(true),
      notesStore.listGroups(),
      notesStore.listMembers(),
    ]);
    const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
    const notes = redactVisibleNotes(page.notes, scope, projects);
    const visibleProjects = scope?.projectIds.length
      ? projects.filter((project) => scope.projectIds.includes(project.id))
      : scope?.restrictionMode === "deny_all"
        ? []
        : projects;
    return c.json({ notes, nextCursor: page.nextCursor, projects: visibleProjects, groups, members });
  });

  app.post("/api/board/reset", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { scope?: unknown; confirm?: unknown };
      if (body.scope !== undefined && typeof body.scope !== "string") return invalidInput(c, "scope");
      if (body.confirm !== undefined && typeof body.confirm !== "string") return invalidInput(c, "confirm");
      const scope = body.scope === "board" ? "board" : "space";
      const ownerName = process.env.OPEN_MCP_OWNER_NAME?.trim() || "Owner";
      const ownerHandle = process.env.OPEN_MCP_OWNER_HANDLE?.trim() || undefined;
      if (scope === "board") {
        if (String(body.confirm ?? "") !== BOARD_RESET_CONFIRM) {
          return c.json({ error: `Type ${BOARD_RESET_CONFIRM} to confirm the reset.`, code: "confirm_required" }, 400);
        }
        const result = await resetWholeBoard({
          db,
          notesStore,
          stateDir,
          hookKey: config.hookSecret,
          ownerName,
          ownerHandle,
        });
        await adminStore.setSetting("first_run", JSON.stringify({
          status: "in_progress",
          step: "password",
          memberId: null,
          keyId: null,
          updatedAt: new Date().toISOString(),
        }));
        await adminStore.recordAudit({
          spaceId: "board",
          actorType: "admin_session",
          actorLabel: "admin",
          action: "board_reset",
          entityType: "space",
          entityId: "board",
          summary: "Board reset completed.",
        });
        return c.json({ ok: true, scope, backup: result.backupName });
      }

      const spaceHeader = c.req.header("x-open-mcp-space")?.trim() ?? "";
      if (!spaceHeader) {
        return c.json({ error: "Space required.", code: "space_required" }, 400);
      }
      if (spaceHeader === "board") {
        return c.json({ error: "not_found", code: "not_found" }, 404);
      }
      const space = await resolveSpaceRef(db, spaceHeader);
      if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
      const expected = space.name || DEFAULT_SPACE_NAME;
      if (String(body.confirm ?? "") !== expected) {
        return c.json({ error: `Type ${expected} to confirm the reset.`, code: "confirm_required" }, 400);
      }
      const result = await runWithSpace(space.id, () => resetBoardSpace({
        db,
        notesStore,
        stateDir,
        hookKey: config.hookSecret,
        spaceId: space.id,
        ownerName,
        ownerHandle,
      }));
      await adminStore.recordAudit({
        spaceId: "board",
        actorType: "admin_session",
        actorLabel: "admin",
        action: "space_reset",
        entityType: "space",
        entityId: space.id,
        summary: `Space ${space.name} reset completed.`,
      });
      return c.json({ ok: true, scope, spaceId: space.id, backup: result.backupName });
    } catch (err) {
      console.error("Board reset failed", err);
      return c.json({ error: "Reset failed.", code: "reset_failed" }, 400);
    }
  });

  app.post("/api/board", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      bindBoundKeyActor(c, body);
      const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
      const projects = await notesStore.listProjects(true);
      const defaults = applyCreateDefaults(
        scope,
        {
          project: body.project ? String(body.project) : undefined,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
        },
        projects,
      );
      const parentRef = body.parentId !== undefined ? String(body.parentId ?? "") : body.parent_id !== undefined ? String(body.parent_id ?? "") : "";
      const relatedRefs = Array.isArray(body.relatedTo) ? body.relatedTo.map(String) : Array.isArray(body.related_to) ? body.related_to.map(String) : [];
      const blockedRefs = Array.isArray(body.blockedBy) ? body.blockedBy.map(String) : Array.isArray(body.blocked_by) ? body.blocked_by.map(String) : [];
      if (!(await requireVisibleRefs(c, [parentRef, ...relatedRefs, ...blockedRefs]))) return notFound(c);
      const note = await notesStore.createNote({
        scopeGuard: scope ? (next) => assertMoveAllowed(scope, next, projects) : undefined,
        title: String(body.title ?? ""),
        body: String(body.body ?? ""),
        project: defaults.project ?? (body.project ? String(body.project) : undefined),
        folder: body.folder ? String(body.folder) : undefined,
        source: body.source ? String(body.source) : "web-ui",
        tags: defaults.tags ?? (Array.isArray(body.tags) ? body.tags.map(String) : undefined),
        kind: body.kind === "handoff" || body.kind === "task" ? body.kind : "note",
        audience: body.audience ? String(body.audience) : body.for ? String(body.for) : undefined,
        priority: body.priority ? String(body.priority) : undefined,
        status:
          body.status === "claimed" || body.status === "in_progress"
            ? "claimed"
            : body.status === "done"
              ? "done"
              : body.status === "open"
                ? "open"
                : undefined,
        claimedBy: body.claimedBy ? String(body.claimedBy) : undefined,
        callerId: body.callerId ? String(body.callerId) : body.caller_id ? String(body.caller_id) : undefined,
        caller: body.caller ? String(body.caller) : undefined,
        assignedToId: body.assignedToId ? String(body.assignedToId) : body.assigned_to_id ? String(body.assigned_to_id) : undefined,
        assignedTo: body.assignedTo ? String(body.assignedTo) : body.assigned_to ? String(body.assigned_to) : undefined,
        watchList: Array.isArray(body.watchList) ? body.watchList.map(String) : Array.isArray(body.watch_list) ? body.watch_list.map(String) : undefined,
        groupId: body.groupId ? String(body.groupId) : body.group_id ? String(body.group_id) : undefined,
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
        actorHandle: body.actorHandle ? String(body.actorHandle) : body.actor_handle ? String(body.actor_handle) : undefined,
        parentId: body.parentId !== undefined ? String(body.parentId ?? "") : body.parent_id !== undefined ? String(body.parent_id ?? "") : undefined,
        dueAt: body.dueAt !== undefined ? String(body.dueAt ?? "") : body.due_at !== undefined ? String(body.due_at ?? "") : undefined,
        slaAt: body.slaAt !== undefined ? String(body.slaAt ?? "") : body.sla_at !== undefined ? String(body.sla_at ?? "") : undefined,
        blockedBy: Array.isArray(body.blockedBy) ? body.blockedBy.map(String) : Array.isArray(body.blocked_by) ? body.blocked_by.map(String) : undefined,
        relatedTo: Array.isArray(body.relatedTo) ? body.relatedTo.map(String) : Array.isArray(body.related_to) ? body.related_to.map(String) : undefined,
      });
      await adminStore.recordAudit({
        spaceId: currentSpaceId(),
        actorType: apiKeyFrom(c) ? "api_key" : "admin_session",
        actorId: apiKeyFrom(c)?.id ?? "",
        actorLabel: apiKeyFrom(c) ? "api_key" : "admin",
        action: "create",
        entityType: "record",
        entityId: note.id,
        summary: `Created record ${note.title}`.slice(0, 500),
      });
      return c.json({ note: await scopedNote(c, note) }, 201);
    } catch (err) {
      return routeError(c, err, "Failed to create note");
    }
  });

  app.patch("/api/board/:id", async (c) => {
    try {
      const id = c.req.param("id");
      const existing = await visibleNote(c, id);
      if (!existing) return notFound(c);
      const body = (await c.req.json()) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      const key = apiKeyFrom(c);
      if (key?.memberId && !body.actorId && !body.actor_id && !body.actor) {
        body.actor_id = key.memberId;
      }
      if (await foreignNoteRefs(body)) return notFound(c);
      const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
      const projects = await notesStore.listProjects(true);
      const parentRef = body.parentId !== undefined || body.parent_id !== undefined ? String(body.parentId ?? body.parent_id ?? "") : "";
      const relatedRefs = body.relatedTo !== undefined || body.related_to !== undefined
        ? (Array.isArray(body.relatedTo) ? body.relatedTo.map(String) : Array.isArray(body.related_to) ? body.related_to.map(String) : [])
        : [];
      const blockedRefs = body.blockedBy !== undefined || body.blocked_by !== undefined
        ? (Array.isArray(body.blockedBy) ? body.blockedBy.map(String) : Array.isArray(body.blocked_by) ? body.blocked_by.map(String) : [])
        : [];
      if (!(await requireVisibleRefs(c, [parentRef, ...relatedRefs, ...blockedRefs]))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const note = await notesStore.updateNote(id, {
        expectedVersion,
        scopeGuard: scope ? (next) => assertMoveAllowed(scope, next, projects) : undefined,
        ...(body.title !== undefined ? { title: String(body.title) } : {}),
        ...(body.body !== undefined ? { body: String(body.body) } : {}),
        ...(body.project !== undefined ? { project: String(body.project) } : {}),
        ...(body.folder !== undefined ? { folder: String(body.folder) } : {}),
        ...(body.tags !== undefined ? { tags: Array.isArray(body.tags) ? body.tags.map(String) : [] } : {}),
        ...(body.audience !== undefined ? { audience: String(body.audience) } : {}),
        ...(body.kind === "note" || body.kind === "handoff" || body.kind === "task" ? { kind: body.kind } : {}),
        ...(body.priority !== undefined ? { priority: String(body.priority) } : {}),
        ...(body.status === "reopen"
          ? { status: "open" as const, claimedBy: "" }
          : body.status === "in_progress" || body.status === "claimed"
            ? { status: "claimed" as const }
            : body.status === "" || body.status === "open" || body.status === "done"
              ? { status: body.status }
              : {}),
        ...(body.status === "reopen"
          ? {}
          : body.claimedBy !== undefined
            ? { claimedBy: String(body.claimedBy) }
            : body.status === "in_progress" || body.status === "claimed"
              ? { claimedBy: String(body.claimedBy ?? "web-ui") }
              : {}),
        ...(body.pinned !== undefined ? { pinned: Boolean(body.pinned) } : {}),
        ...(body.callerId !== undefined || body.caller_id !== undefined
          ? { callerId: String(body.callerId ?? body.caller_id ?? "") }
          : body.caller !== undefined
            ? { caller: String(body.caller ?? "") }
            : {}),
        ...(body.assignedToId !== undefined || body.assigned_to_id !== undefined
          ? { assignedToId: String(body.assignedToId ?? body.assigned_to_id ?? "") }
          : body.assignedTo !== undefined || body.assigned_to !== undefined
            ? { assignedTo: String(body.assignedTo ?? body.assigned_to ?? "") }
            : {}),
        ...(body.watchList !== undefined || body.watch_list !== undefined
          ? { watchList: Array.isArray(body.watchList) ? body.watchList.map(String) : Array.isArray(body.watch_list) ? body.watch_list.map(String) : [] }
          : {}),
        ...(body.groupId !== undefined || body.group_id !== undefined
          ? { groupId: String(body.groupId ?? body.group_id ?? "") }
          : {}),
        ...(body.comment !== undefined ? { comment: String(body.comment ?? "") } : {}),
        ...(body.status === "blocked" ? { status: "blocked" as const } : {}),
        ...(body.parentId !== undefined || body.parent_id !== undefined
          ? { parentId: String(body.parentId ?? body.parent_id ?? "") }
          : {}),
        ...(body.dueAt !== undefined || body.due_at !== undefined
          ? { dueAt: String(body.dueAt ?? body.due_at ?? "") }
          : {}),
        ...(body.slaAt !== undefined || body.sla_at !== undefined
          ? { slaAt: String(body.slaAt ?? body.sla_at ?? "") }
          : {}),
        ...(body.blockedBy !== undefined || body.blocked_by !== undefined
          ? { blockedBy: Array.isArray(body.blockedBy) ? body.blockedBy.map(String) : Array.isArray(body.blocked_by) ? body.blocked_by.map(String) : [] }
          : {}),
        ...(body.relatedTo !== undefined || body.related_to !== undefined
          ? { relatedTo: Array.isArray(body.relatedTo) ? body.relatedTo.map(String) : Array.isArray(body.related_to) ? body.related_to.map(String) : [] }
          : {}),
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
        actorHandle: body.actorHandle ? String(body.actorHandle) : body.actor_handle ? String(body.actor_handle) : undefined,
      });
      setEtag(c, note.version);
      return c.json({ note: await scopedNote(c, note) });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to update note");
    }
  });

  app.post("/api/board/:id/trash", async (c) => {
    try {
      const existing = await visibleNote(c, c.req.param("id"));
      if (!existing) return notFound(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      bindBoundKeyActor(c, body);
      if (!(await noteInSpace(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const note = await notesStore.trashNote(c.req.param("id"), {
        expectedVersion,
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
        actorHandle: body.actorHandle ? String(body.actorHandle) : body.actor_handle ? String(body.actor_handle) : undefined,
      });
      return c.json({ note: await scopedNote(c, note) });
    } catch (err) {
      return scopedStoreError(c, err, "Not found", 404);
    }
  });

  app.post("/api/board/:id/restore", async (c) => {
    try {
      const existing = await visibleNote(c, c.req.param("id"));
      if (!existing) return notFound(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      bindBoundKeyActor(c, body);
      if (!(await noteInSpace(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const note = await notesStore.restoreNote(c.req.param("id"), {
        expectedVersion,
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
        actorHandle: body.actorHandle ? String(body.actorHandle) : body.actor_handle ? String(body.actor_handle) : undefined,
      });
      return c.json({ note: await scopedNote(c, note) });
    } catch (err) {
      return scopedStoreError(c, err, "Not found", 404);
    }
  });

  app.get("/api/board/export", async (c) => {
    const scope = c.req.query("scope") === "board" ? "board" : "space";
    if (scope === "board") {
      const spaces = await listSpaces(db);
      const exported = [];
      for (const space of spaces) {
        const payload = await runWithSpace(space.id, () => notesStore.exportBoard());
        exported.push({ spaceId: space.id, spaceSlug: space.slug, name: space.name, ...payload });
      }
      const body = {
        version: 2,
        exportedAt: new Date().toISOString(),
        scope: "board",
        spaces: exported,
      };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="board-export.json"',
        },
      });
    }
    const spaceHeader = c.req.header("x-open-mcp-space")?.trim() ?? "";
    if (!spaceHeader) return c.json({ error: "Space required.", code: "space_required" }, 400);
    if (spaceHeader === "board") return c.json({ error: "not_found", code: "not_found" }, 404);
    const space = await resolveSpaceRef(db, spaceHeader);
    if (!space) return c.json({ error: "not_found", code: "not_found" }, 404);
    const payload = await runWithSpace(space.id, () => notesStore.exportBoard());
    return new Response(JSON.stringify({ ...payload, scope: "space", spaceId: space.id, spaceSlug: space.slug }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="space-${space.slug}-export.json"`,
      },
    });
  });

  app.post("/api/board/import", async (c) => {
    try {
      const body = (await c.req.json()) as { notes?: unknown };
      if (!Array.isArray(body.notes)) {
        return c.json({ error: "import_failed", code: "import_failed" }, 400);
      }
      const notes = body.notes as Record<string, unknown>[];
      if (c.req.query("dry_run") === "1") {
        let creates = 0;
        let updates = 0;
        let skips = 0;
        const conflicts: string[] = [];
        const errors: string[] = [];
        for (const raw of notes) {
          const id = String(raw?.id ?? "").trim();
          if (!id) {
            errors.push("A record is missing an id.");
            continue;
          }
          const existing = await notesStore.getNoteById(id);
          if (!existing) {
            creates++;
            continue;
          }
          const incomingUpdated = String(raw.updatedAt ?? raw.updated_at ?? "");
          if (incomingUpdated && Date.parse(existing.updatedAt) >= Date.parse(incomingUpdated)) {
            skips++;
            if (existing.title !== String(raw.title ?? existing.title) || existing.body !== String(raw.body ?? existing.body)) {
              conflicts.push(id);
            }
            continue;
          }
          updates++;
        }
        return c.json({ dryRun: true, creates, updates, skips, conflicts, errors, imported: creates, updated: updates, skipped: skips });
      }
      const result = await notesStore.importBoard(notes);
      return c.json(await redactConflictForRequest(c, result));
    } catch (err) {
      if (err instanceof ImportValidationError && err.code === "import_id_exists") {
        return c.json({ error: err.code, code: err.code, message: err.message }, 409);
      }
      if (err instanceof ImportValidationError && err.code === "import_member_not_found") {
        return notFound(c);
      }
      if (err instanceof ImportValidationError && err.code !== "import_failed") {
        return c.json({ error: err.code, code: err.code, message: err.message }, 400);
      }
      console.error("[open-mcp] Import failed:", err);
      return c.json({ error: "import_failed", code: "import_failed" }, 400);
    }
  });

  app.post("/api/board/bulk", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      const key = apiKeyFrom(c);
      if (key?.memberId && !body.actorId && !body.actor_id && !body.actor) {
        body.actor_id = key.memberId;
      }
      const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id).trim()).filter(Boolean) : [];
      for (const id of ids) {
        if (!(await visibleNote(c, id))) return notFound(c);
      }
      const rawVersions =
        body.expected_versions && typeof body.expected_versions === "object" && !Array.isArray(body.expected_versions)
          ? (body.expected_versions as Record<string, unknown>)
          : body.expectedVersions && typeof body.expectedVersions === "object" && !Array.isArray(body.expectedVersions)
            ? (body.expectedVersions as Record<string, unknown>)
            : null;
      if (!rawVersions) return versionRequired(c);
      const versionById = new Map<string, unknown>();
      for (const [key, value] of Object.entries(rawVersions)) versionById.set(key.trim(), value);
      const expectedVersions: Record<string, number> = {};
      for (const id of ids) {
        if (!versionById.has(id)) return versionRequired(c);
        const raw = versionById.get(id);
        if (raw === undefined || raw === null || raw === "") return versionRequired(c);
        const version = parseVersionValue(raw);
        if (version == null) {
          return c.json({ error: "expected_versions values must be integers from 1 to 2147483647.", code: "invalid_version" }, 400);
        }
        expectedVersions[id] = version;
      }
      const result = await notesStore.bulkUpdateDetailed(ids, {
        assignedToId: body.assignedToId !== undefined ? String(body.assignedToId ?? "") : body.assigned_to_id !== undefined ? String(body.assigned_to_id ?? "") : undefined,
        status: body.status ? String(body.status) : undefined,
        priority: body.priority ? String(body.priority) : undefined,
        addTag: body.addTag ? String(body.addTag) : body.add_tag ? String(body.add_tag) : undefined,
        archive: Boolean(body.archive),
        restore: Boolean(body.restore),
        expectedVersions,
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
      });
      const redacted = [];
      for (const note of result.updated) redacted.push(await scopedNote(c, note));
      const results = [];
      for (const item of result.results) {
        results.push(item.current ? { ...item, current: await redactConflictForRequest(c, item.current) } : item);
      }
      return c.json({ notes: redacted, results });
    } catch (err) {
      return scopedStoreError(c, err, "Bulk update failed");
    }
  });

  app.post("/api/board/:id/copy", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const target = String(body.target_space_id ?? body.targetSpaceId ?? "").trim();
      if (!target) return c.json({ error: "target_space_id is required" }, 400);
      const note = await notesStore.copyNoteToSpace(c.req.param("id"), target);
      return c.json({ note: await scopedNote(c, note) }, 201);
    } catch (err) {
      return routeError(c, err, "Copy failed");
    }
  });

  app.post("/api/board/sweep-overdue", async (c) => {
    try {
      const result = await notesStore.sweepOverdue();
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Sweep failed" }, 400);
    }
  });

  app.get("/api/board/:id/activity", async (c) => {
    try {
      const note = await visibleNote(c, c.req.param("id"));
      if (!note) return notFound(c);
      setEtag(c, note.version);
      const cursor = c.req.query("cursor") || undefined;
      const limitRaw = c.req.query("limit");
      const page = await notesStore.listActivityPage(c.req.param("id"), {
        cursor,
        limit: cursor || limitRaw ? (limitRaw ? Number(limitRaw) : 50) : undefined,
      });
      return c.json({ activity: page.activity, nextCursor: page.nextCursor });
    } catch (err) {
      return routeError(c, err, "Not found", 404);
    }
  });

  app.get("/api/board/:id/links", async (c) => {
    const visible = await visibleNote(c, c.req.param("id"));
    if (!visible) return notFound(c);
    try {
      const listed = await notesStore.listRecordLinks(c.req.param("id"));
      setEtag(c, listed.record.version);
      const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
      if (!scope) return c.json(listed);
      const projects = await notesStore.listProjects(true);
      const all = await notesStore.listAllNotes(true);
      const visibleIds = visibleNoteIds(all, scope, projects);
      return c.json({
        record: redactNoteGraph(listed.record, visibleIds, all),
        parent: listed.parent && visibleIds.has(listed.parent.id) ? listed.parent : null,
        subtasks: listed.subtasks.filter((note) => visibleIds.has(note.id)).map((note) => redactNoteGraph(note, visibleIds, all)),
        blockedBy: listed.blockedBy.filter((item) => visibleIds.has(item.id)),
        blocking: listed.blocking.filter((item) => visibleIds.has(item.id)),
        relatedTo: listed.relatedTo.filter((item) => visibleIds.has(item.id)),
        links: listed.links.filter((link) => visibleIds.has(link.fromId) && visibleIds.has(link.toId)),
      });
    } catch (err) {
      return routeError(c, err, "Not found", 404);
    }
  });

  app.get("/api/board/:id/subtasks", async (c) => {
    try {
      const parent = await visibleNote(c, c.req.param("id"));
      if (!parent) return notFound(c);
      setEtag(c, parent.version);
      const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
      const projects = await notesStore.listProjects(true);
      const notes = (await notesStore.listSubtasks(c.req.param("id"))).filter((note) => noteVisible(note, scope, projects));
      return c.json({ notes });
    } catch (err) {
      return routeError(c, err, "Not found", 404);
    }
  });

  app.post("/api/board/:id/links", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      bindBoundKeyActor(c, body);
      const toId = String(body.toId ?? body.to_id ?? body.target ?? "");
      if (!(await visibleNote(c, c.req.param("id"))) || !(await visibleNote(c, toId))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const link = await notesStore.linkRecords(
        c.req.param("id"),
        String(body.toId ?? body.to_id ?? body.target ?? ""),
        String(body.kind ?? "blocked_by"),
        {
          expectedVersion,
          actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
          actor: body.actor ? String(body.actor) : undefined,
        },
      );
      setEtag(c, link.version);
      return c.json({ link, version: link.version }, 201);
    } catch (err) {
      return scopedStoreError(c, err, "Failed to link records");
    }
  });

  app.post("/api/board/:id/unlink", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      bindBoundKeyActor(c, body);
      const toId = String(body.toId ?? body.to_id ?? body.target ?? "");
      if (!(await visibleNote(c, c.req.param("id"))) || !(await visibleNote(c, toId))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const result = await notesStore.unlinkRecords(
        c.req.param("id"),
        String(body.toId ?? body.to_id ?? body.target ?? ""),
        String(body.kind ?? "blocked_by"),
        {
          expectedVersion,
          actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
          actor: body.actor ? String(body.actor) : undefined,
        },
      );
      setEtag(c, result.version);
      return c.json(result);
    } catch (err) {
      return scopedStoreError(c, err, "Failed to unlink records");
    }
  });

  app.delete("/api/board/:id", async (c) => {
    try {
      await notesStore.purgeNote(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      return routeError(c, err, "Not found", 404);
    }
  });

  app.get("/api/board/:id", async (c) => {
    const note = await visibleNote(c, c.req.param("id"));
    if (!note) return c.json({ error: "not_found", code: "not_found" }, 404);
    setEtag(c, note.version);
    const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
    if (!scope) return c.json({ note });
    const projects = await notesStore.listProjects(true);
    const all = await notesStore.listAllNotes(true);
    return c.json({ note: redactNoteGraph(note, visibleNoteIds(all, scope, projects), all) });
  });

  app.post("/api/board/:id/reopen", async (c) => {
    try {
      const existing = await visibleNote(c, c.req.param("id"));
      if (!existing) return notFound(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      const key = apiKeyFrom(c);
      if (key?.memberId && !body.actorId && !body.actor_id && !body.actor) {
        body.actor_id = key.memberId;
      }
      if (!(await noteInSpace(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const note = await notesStore.updateNote(c.req.param("id"), {
        expectedVersion,
        status: "open",
        claimedBy: "",
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
      });
      return c.json({ note: await scopedNote(c, note) });
    } catch (err) {
      return scopedStoreError(c, err, "Not found", 404);
    }
  });

  app.post("/api/board/:id/comment", async (c) => {
    try {
      const existing = await visibleNote(c, c.req.param("id"));
      if (!existing) return notFound(c);
      const body = (await c.req.json()) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      const key = apiKeyFrom(c);
      if (key?.memberId && !body.actorId && !body.actor_id && !body.actor) {
        body.actor_id = key.memberId;
      }
      if (!(await noteInSpace(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const note = await notesStore.appendToNote(c.req.param("id"), String(body.comment ?? body.text ?? ""), {
        expectedVersion,
        actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
        actor: body.actor ? String(body.actor) : undefined,
      });
      return c.json({ note: await scopedNote(c, note) });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to add comment");
    }
  });

  // ---- Directory API ----
  app.get("/api/directory", async (c) => c.json({ members: await notesStore.listMembers() }));

  app.post("/api/directory", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      notesStore.lastGeneratedSigningSecret = "";
      const expectedVersion = expectedVersionFrom(c, body);
      const member = await notesStore.createMember({
        name: String(body.name ?? ""),
        handle: body.handle ? String(body.handle) : undefined,
        kind: body.kind ? String(body.kind) : "user",
        role: body.role ? String(body.role) : undefined,
        webhookUrl: body.webhookUrl ? String(body.webhookUrl) : body.webhook_url ? String(body.webhook_url) : undefined,
        webhookSecret: body.webhookSecret ? String(body.webhookSecret) : body.webhook_secret ? String(body.webhook_secret) : undefined,
        webhookSigningSecret: body.webhookSigningSecret ? String(body.webhookSigningSecret) : body.webhook_signing_secret ? String(body.webhook_signing_secret) : undefined,
        generateSigningSecret: body.generateSigningSecret === true || body.generate_signing_secret === true,
        webhookLabels: Array.isArray(body.webhookLabels) ? body.webhookLabels.map(String) : Array.isArray(body.webhook_labels) ? body.webhook_labels.map(String) : undefined,
        webhookEvents: Array.isArray(body.webhookEvents)
          ? body.webhookEvents.map(String)
          : Array.isArray(body.webhook_events)
            ? body.webhook_events.map(String)
            : undefined,
        upsert: body.upsert !== false,
        expectedVersion: expectedVersion ?? undefined,
      });
      const signingSecret = notesStore.lastGeneratedSigningSecret || undefined;
      notesStore.lastGeneratedSigningSecret = "";
      return c.json({ member, ...(signingSecret ? { signingSecret } : {}) }, 201);
    } catch (err) {
      return scopedStoreError(c, err, "Failed to save directory member");
    }
  });

  app.patch("/api/directory/:id", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      if (!(await notesStore.findMember(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      notesStore.lastGeneratedSigningSecret = "";
      const member = await notesStore.updateMember(c.req.param("id"), {
        expectedVersion,
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.handle !== undefined ? { handle: String(body.handle) } : {}),
        ...(body.kind !== undefined ? { kind: String(body.kind) } : {}),
        ...(body.role !== undefined ? { role: String(body.role) } : {}),
        ...(body.webhookUrl !== undefined || body.webhook_url !== undefined
          ? { webhookUrl: String(body.webhookUrl ?? body.webhook_url ?? "") }
          : {}),
        ...(body.webhookSecret !== undefined || body.webhook_secret !== undefined
          ? { webhookSecret: String(body.webhookSecret ?? body.webhook_secret ?? "") }
          : {}),
        ...(body.webhookSigningSecret !== undefined || body.webhook_signing_secret !== undefined
          ? { webhookSigningSecret: String(body.webhookSigningSecret ?? body.webhook_signing_secret ?? "") }
          : {}),
        ...(body.generateSigningSecret === true || body.generate_signing_secret === true ? { generateSigningSecret: true } : {}),
        ...(body.webhookEnabled !== undefined || body.webhook_enabled !== undefined
          ? { webhookEnabled: body.webhookEnabled === true || body.webhook_enabled === true }
          : {}),
        ...(body.webhookLabels !== undefined || body.webhook_labels !== undefined
          ? { webhookLabels: Array.isArray(body.webhookLabels) ? body.webhookLabels.map(String) : Array.isArray(body.webhook_labels) ? body.webhook_labels.map(String) : [] }
          : {}),
        ...(body.webhookEvents !== undefined || body.webhook_events !== undefined
          ? { webhookEvents: Array.isArray(body.webhookEvents) ? body.webhookEvents.map(String) : Array.isArray(body.webhook_events) ? body.webhook_events.map(String) : [] }
          : {}),
      });
      const signingSecret = notesStore.lastGeneratedSigningSecret || undefined;
      notesStore.lastGeneratedSigningSecret = "";
      return c.json({ member, ...(signingSecret ? { signingSecret } : {}) });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to update directory member");
    }
  });

  app.get("/api/directory/:id/delete-preview", async (c) => {
    const preview = await notesStore.previewDeleteMember(c.req.param("id"));
    if (!preview) return c.json({ error: "not_found", code: "not_found" }, 404);
    setEtag(c, preview.member.version);
    return c.json({ preview });
  });

  app.delete("/api/directory/:id", async (c) => {
    try {
      const query = (c.req.query("revoke_keys") ?? "").trim().toLowerCase();
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const denied = await actorOverrideDenied(c, body);
      if (denied) return denied;
      bindBoundKeyActor(c, body);
      const existing = await notesStore.findMember(c.req.param("id"));
      if (!existing) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const bodyFlag = body.revoke_keys ?? body.revokeKeys;
      const revokeKeys = query
        ? !(query === "false" || query === "0" || query === "no")
        : bodyFlag === undefined
          ? true
          : !(bodyFlag === false || bodyFlag === "false" || bodyFlag === 0 || bodyFlag === "0");
      const deleted = await notesStore.deleteMember(c.req.param("id"), {
        revokeKeys,
        expectedVersion,
        actor: {
          actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
          actor: body.actor ? String(body.actor) : undefined,
        },
      });
      if (!deleted) return notFound(c);
      return c.json({
        deleted: deleted.member,
        revokeKeys: deleted.revokeKeys,
        preview: deleted.preview,
      });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to delete directory member", 404);
    }
  });

  app.post("/api/directory/:id/test-webhook", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const denied = await actorOverrideDenied(c, body);
    if (denied) return denied;
    bindBoundKeyActor(c, body);
    const actor = await notesStore.resolveActor({
      actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
      actor: body.actor ? String(body.actor) : undefined,
    });
    const result = await notesStore.testMemberWebhook(c.req.param("id"), actor);
    if (!result.ok && /not found/i.test(result.text)) return notFound(c);
    return c.json(result, result.ok ? 200 : 400);
  });

  app.post("/api/directory/:id/ping", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const denied = await actorOverrideDenied(c, body);
    if (denied) return denied;
    bindBoundKeyActor(c, body);
    const actor = await notesStore.resolveActor({
      actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
      actor: body.actor ? String(body.actor) : undefined,
    });
    const result = await notesStore.testMemberWebhook(c.req.param("id"), actor);
    if (!result.ok && /not found/i.test(result.text)) return notFound(c);
    return c.json(result, result.ok ? 200 : 400);
  });

  app.post("/api/directory/owner", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const member = await notesStore.ensureOwnerMember({
        name: body.name ? String(body.name) : undefined,
        handle: body.handle ? String(body.handle) : undefined,
        role: body.role ? String(body.role) : undefined,
      });
      return c.json({ member });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to seed owner" }, 400);
    }
  });

  // ---- Groups API ----
  app.get("/api/groups", async (c) => c.json({ groups: await notesStore.listGroups() }));

  app.post("/api/groups", async (c) => {
    try {
      const body = (await c.req.json()) as {
        name?: string;
        description?: string;
        webhookUrl?: string;
        webhookBearer?: string;
        webhookSigningSecret?: string;
        generateSigningSecret?: boolean;
        webhookLabels?: string[];
      };
      notesStore.lastGeneratedSigningSecret = "";
      const group = await notesStore.createGroup({
        name: body.name ?? "",
        description: body.description,
        webhookUrl: body.webhookUrl,
        webhookBearer: body.webhookBearer,
        webhookSigningSecret: body.webhookSigningSecret,
        generateSigningSecret: body.generateSigningSecret === true,
        webhookLabels: Array.isArray(body.webhookLabels) ? body.webhookLabels.map(String) : undefined,
      });
      const signingSecret = notesStore.lastGeneratedSigningSecret || undefined;
      notesStore.lastGeneratedSigningSecret = "";
      return c.json({ group, ...(signingSecret ? { signingSecret } : {}) }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to create group" }, 400);
    }
  });

  app.patch("/api/groups/:id", async (c) => {
    try {
      if (!(await notesStore.getGroup(c.req.param("id")))) return notFound(c);
      const body = (await c.req.json()) as {
        name?: string;
        description?: string;
        webhookUrl?: string | null;
        webhookBearer?: string | null;
        webhookSigningSecret?: string | null;
        generateSigningSecret?: boolean;
        webhookEnabled?: boolean;
        webhook_enabled?: boolean;
        webhookLabels?: string[];
      } & Record<string, unknown>;
      if (body.webhookEnabled === undefined && body.webhook_enabled !== undefined) {
        body.webhookEnabled = body.webhook_enabled === true;
      }
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      notesStore.lastGeneratedSigningSecret = "";
      const group = await notesStore.updateGroup(c.req.param("id"), { ...body, expectedVersion });
      const signingSecret = notesStore.lastGeneratedSigningSecret || undefined;
      notesStore.lastGeneratedSigningSecret = "";
      return c.json({ group, ...(signingSecret ? { signingSecret } : {}) });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to update group");
    }
  });

  app.delete("/api/groups/:id", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const existing = await notesStore.getGroup(c.req.param("id"));
      if (!existing) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const deleted = await notesStore.deleteGroup(c.req.param("id"), expectedVersion);
      if (!deleted) return notFound(c);
      return c.json({ deleted });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to delete group", 404);
    }
  });

  app.get("/api/groups/:id/members", async (c) => {
    try {
      const group = await notesStore.getGroup(c.req.param("id"));
      if (!group) return notFound(c);
      setEtag(c, group.version);
      const members = await notesStore.listGroupMembers(c.req.param("id"));
      return c.json({ members });
    } catch (err) {
      return routeError(c, err, "Group not found", 404);
    }
  });

  app.post("/api/groups/:id/members", async (c) => {
    try {
      const body = (await c.req.json()) as { member?: string; memberId?: string; member_id?: string } & Record<string, unknown>;
      if (!(await notesStore.getGroup(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const before = await notesStore.getGroup(c.req.param("id"));
      const members = await notesStore.addGroupMember(
        c.req.param("id"),
        String(body.member ?? body.memberId ?? body.member_id ?? ""),
        expectedVersion,
      );
      const after = await notesStore.getGroup(c.req.param("id"));
      if (!after) return notFound(c);
      setEtag(c, after.version);
      return c.json({ members, version: after.version }, after.version === before?.version ? 200 : 201);
    } catch (err) {
      return scopedStoreError(c, err, "Failed to add group member");
    }
  });

  app.delete("/api/groups/:id/members/:memberId", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      if (!(await notesStore.getGroup(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const members = await notesStore.removeGroupMember(c.req.param("id"), c.req.param("memberId"), expectedVersion);
      const group = await notesStore.getGroup(c.req.param("id"));
      if (!group) return notFound(c);
      setEtag(c, group.version);
      return c.json({ members, version: group.version });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to remove group member");
    }
  });

  app.post("/api/groups/:id/test-webhook", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const denied = await actorOverrideDenied(c, body);
    if (denied) return denied;
    bindBoundKeyActor(c, body);
    const actor = await notesStore.resolveActor({
      actorId: body.actorId ? String(body.actorId) : body.actor_id ? String(body.actor_id) : undefined,
      actor: body.actor ? String(body.actor) : undefined,
    });
    const result = await notesStore.testGroupWebhook(c.req.param("id"), actor);
    if (!result.ok && /not found/i.test(result.text)) return notFound(c);
    return c.json(result, result.ok ? 200 : 400);
  });

  // ---- Projects API ----
  app.get("/api/projects", async (c) => {
    const includeArchived = c.req.query("includeArchived") !== "false";
    const projects = await notesStore.listProjects(includeArchived);
    const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
    const visible = scope?.projectIds.length
      ? projects.filter((project) => scope.projectIds.includes(project.id))
      : scope?.restrictionMode === "deny_all"
        ? []
        : projects;
    return c.json({ projects: visible });
  });

  app.post("/api/projects", async (c) => {
    try {
      const body = (await c.req.json()) as { name?: string; description?: string };
      const project = await notesStore.createProject({
        name: body.name ?? "",
        description: body.description,
      });
      return c.json({ project }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to create project" }, 400);
    }
  });

  app.post("/api/projects/:id/archive", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      if (!(await notesStore.findProject(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const project = await notesStore.archiveProject(c.req.param("id"), expectedVersion);
      if (!project) return c.json({ error: "not_found", code: "not_found" }, 404);
      return c.json({ project });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to archive project", 404);
    }
  });

  app.patch("/api/projects/:id", async (c) => {
    try {
      const body = (await c.req.json()) as { name?: string; description?: string } & Record<string, unknown>;
      if (!(await notesStore.findProject(c.req.param("id")))) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const project = await notesStore.updateProject(c.req.param("id"), {
        expectedVersion,
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.description !== undefined ? { description: String(body.description) } : {}),
      });
      return c.json({ project });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to update project");
    }
  });

  // ---- API Keys & Audit API ----
  app.post("/api/connect/test", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { endpoint?: string; secret?: string; keyId?: string };
      const result = await runConnectTest({
        endpoint: body.endpoint,
        secret: body.secret,
        requestHost: currentHost(c),
        publicUrl: (await adminStore.getSetting("public_url")) || config.publicUrl || "",
      });
      return c.json({ ok: result.ok, result: result.result, text: result.text });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Connection test failed" }, 400);
    }
  });

  app.get("/api/keys", async (c) => {
    const [keys, events] = await Promise.all([
      keyStore.listKeys(),
      keyStore.listEvents({ limit: 50 }),
    ]);
    return c.json({ keys, events });
  });

  app.post("/api/keys", async (c) => {
    try {
      const body = (await c.req.json()) as {
        label?: string;
        note?: string;
        memberId?: string;
        member_id?: string;
        access?: string;
        projectIds?: string[];
        project_ids?: string[];
        labelNames?: string[];
        label_names?: string[];
      };
      const memberRaw = (body.memberId ?? body.member_id ?? "").trim();
      let memberId: string | null = null;
      if (memberRaw) {
        const member = await notesStore.findMember(memberRaw);
        if (!member) return c.json({ error: "not_found", code: "not_found" }, 404);
        memberId = member.id;
      }
      const created = await keyStore.createKey({
        label: body.label ?? "",
        note: body.note,
        createdBy: "web-ui",
        memberId,
        access: body.access === "read" ? "read" : "write",
        projectIds: body.projectIds ?? body.project_ids,
        labelNames: body.labelNames ?? body.label_names,
      });
      bus.emit("keys", created.key.id, currentSpaceId());
      return c.json(created, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to create key" }, 400);
    }
  });

  app.patch("/api/keys/:id", async (c) => {
    try {
      const body = (await c.req.json()) as {
        note?: string;
        memberId?: string | null;
        member_id?: string | null;
        access?: string;
        projectIds?: string[];
        project_ids?: string[];
        labelNames?: string[];
        label_names?: string[];
      };
      let memberId: string | null | undefined;
      if (body.memberId !== undefined || body.member_id !== undefined) {
        const raw = body.memberId !== undefined ? body.memberId : body.member_id;
        if (!raw) memberId = null;
        else {
          const member = await notesStore.findMember(String(raw));
          if (!member) return c.json({ error: "not_found", code: "not_found" }, 404);
          memberId = member.id;
        }
      }
      const before = (await keyStore.listKeys()).find((item) => item.id === c.req.param("id"));
      const key = await keyStore.updateKey(c.req.param("id"), {
        ...(body.note !== undefined ? { note: String(body.note) } : {}),
        ...(memberId !== undefined ? { memberId } : {}),
        ...(body.access !== undefined ? { access: body.access === "read" ? "read" as const : "write" as const } : {}),
        ...(body.projectIds !== undefined || body.project_ids !== undefined
          ? { projectIds: body.projectIds ?? body.project_ids ?? [] }
          : {}),
        ...(body.labelNames !== undefined || body.label_names !== undefined
          ? { labelNames: body.labelNames ?? body.label_names ?? [] }
          : {}),
      });
      if (!key) return c.json({ error: "not_found", code: "not_found" }, 404);
      if (
        before &&
        (before.access !== key.access ||
          JSON.stringify(before.projectIds) !== JSON.stringify(key.projectIds) ||
          JSON.stringify(before.labelNames) !== JSON.stringify(key.labelNames) ||
          before.restrictionMode !== key.restrictionMode)
      ) {
        await writeAdminAudit(db, {
          spaceId: key.spaceId,
          actorType: "admin_session",
          actorLabel: "admin",
          action: "scope change",
          entityType: "api_key",
          entityId: key.id,
          summary: `Scope change on key ${key.label}: access ${before.access} -> ${key.access}; projects ${JSON.stringify(before.projectIds)} -> ${JSON.stringify(key.projectIds)}; labels ${JSON.stringify(before.labelNames)} -> ${JSON.stringify(key.labelNames)}`,
        });
      }
      bus.emit("keys", key.id, currentSpaceId());
      return c.json({ key });
    } catch (err) {
      return routeError(c, err, "Failed to update key");
    }
  });

  app.delete("/api/keys/:id", async (c) => {
    try {
      const deleted = await keyStore.deleteRevokedKey(c.req.param("id"), "web-ui");
      await writeAdminAudit(db, {
        spaceId: deleted.spaceId,
        actorType: "admin_session",
        actorLabel: "admin",
        action: "key delete",
        entityType: "api_key",
        entityId: deleted.id,
        summary: `Deleted revoked key ${deleted.label} (${deleted.tokenPrefix})`,
      });
      bus.emit("keys", deleted.id, currentSpaceId());
      return c.json({ key: deleted });
    } catch (err) {
      if (err instanceof Error && "reason" in err && (err as { reason: string }).reason === "active") {
        return c.json({ error: err.message, code: "key_active" }, 409);
      }
      return notFound(c);
    }
  });

  app.post("/api/keys/:id/rotate", async (c) => {
    const previous = await keyStore.getKey(c.req.param("id"));
    const rotated = await keyStore.rotateKey(c.req.param("id"), "web-ui");
    if (!previous || !rotated) return notFound(c);
    bus.emit("keys", rotated.key.id, currentSpaceId());
    return c.json({
      ...rotated,
      oldKeyStillActive: true,
      oldKeyId: previous.id,
      oldKeyPrefix: previous.tokenPrefix,
      message: "old key still active, revoke it when clients are switched",
    }, 201);
  });

  app.post("/api/keys/:id/revoke", async (c) => {
    const revoked = await keyStore.revokeKey(c.req.param("id"), "web-ui");
    if (!revoked) return c.json({ error: "not_found", code: "not_found" }, 404);
    bus.emit("keys", revoked.id, currentSpaceId());
    return c.json({ key: revoked });
  });

  // ---- Global Webhooks API ----
  app.get("/api/hooks", async (c) => c.json({ hooks: await notesStore.listHooks() }));

  app.post("/api/hooks", async (c) => {
    try {
      const body = (await c.req.json()) as {
        id?: string;
        name?: string;
        url?: string;
        bearer?: string;
        signingSecret?: string;
        generateSigningSecret?: boolean;
        enabled?: boolean;
        webhookEnabled?: boolean;
        webhook_enabled?: boolean;
        webhookLabels?: string[];
        webhook_labels?: string[];
        environment?: "preview" | "production" | "all";
      } & Record<string, unknown>;
      if (body.id && !(await notesStore.listHooks()).some((hook) => hook.id === body.id)) return notFound(c);
      const expectedVersion = body.id ? expectedVersionFrom(c, body) : null;
      if (body.id && expectedVersion == null) return versionRequired(c);
      notesStore.lastGeneratedSigningSecret = "";
      const hook = await notesStore.saveHook({
        id: body.id,
        name: body.name ?? "",
        url: body.url ?? "",
        bearer: body.bearer,
        signingSecret: body.signingSecret,
        generateSigningSecret: body.generateSigningSecret === true,
        webhookEnabled:
          body.webhookEnabled !== undefined
            ? body.webhookEnabled === true
            : body.webhook_enabled !== undefined
              ? body.webhook_enabled === true
              : body.enabled !== undefined
                ? body.enabled === true
                : undefined,
        webhookLabels: Array.isArray(body.webhookLabels)
          ? body.webhookLabels.map(String)
          : Array.isArray(body.webhook_labels)
            ? body.webhook_labels.map(String)
            : undefined,
        environment: body.environment ?? "all",
        expectedVersion: expectedVersion ?? undefined,
      });
      const signingSecret = notesStore.lastGeneratedSigningSecret || undefined;
      notesStore.lastGeneratedSigningSecret = "";
      return c.json({ hook, ...(signingSecret ? { signingSecret } : {}) }, 201);
    } catch (err) {
      return scopedStoreError(c, err, "Failed to save webhook");
    }
  });

  app.patch("/api/hooks/:id", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const existing = (await notesStore.listHooks()).find((hook) => hook.id === c.req.param("id"));
      if (!existing) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      notesStore.lastGeneratedSigningSecret = "";
      const hook = await notesStore.saveHook({
        id: existing.id,
        name: body.name !== undefined ? String(body.name) : existing.name,
        url: body.url !== undefined ? String(body.url) : existing.url,
        bearer: body.bearer !== undefined ? String(body.bearer) : undefined,
        signingSecret: body.signingSecret !== undefined ? String(body.signingSecret) : undefined,
        generateSigningSecret: body.generateSigningSecret === true,
        webhookEnabled:
          body.webhookEnabled !== undefined
            ? body.webhookEnabled === true
            : body.webhook_enabled !== undefined
              ? body.webhook_enabled === true
              : body.enabled !== undefined
                ? body.enabled === true
                : undefined,
        webhookLabels: Array.isArray(body.webhookLabels)
          ? body.webhookLabels.map(String)
          : Array.isArray(body.webhook_labels)
            ? body.webhook_labels.map(String)
            : undefined,
        environment: body.environment === "preview" || body.environment === "production" || body.environment === "all"
          ? body.environment
          : existing.environment,
        expectedVersion,
      });
      const signingSecret = notesStore.lastGeneratedSigningSecret || undefined;
      notesStore.lastGeneratedSigningSecret = "";
      return c.json({ hook, ...(signingSecret ? { signingSecret } : {}) });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to update webhook");
    }
  });

  app.delete("/api/hooks/:id", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const existing = (await notesStore.listHooks()).find((hook) => hook.id === c.req.param("id"));
      if (!existing) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const ok = await notesStore.deleteHook(c.req.param("id"), expectedVersion);
      if (!ok) return notFound(c);
      return c.json({ ok: true });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to delete webhook", 404);
    }
  });

  app.post("/api/hooks/:id/test", async (c) => {
    const hook = await notesStore.getDecryptedHook(c.req.param("id"));
    if (!hook) return c.json({ error: "not_found", code: "not_found" }, 404);
    const result = await notesStore.testGlobalWebhook(c.req.param("id"));
    return c.json(result, result.ok ? 200 : 400);
  });

  app.get("/api/webhooks/deliveries", async (c) => {
    const okRaw = c.req.query("ok");
    const statusRaw = (c.req.query("status") || "").trim();
    const ok = okRaw === "true" || okRaw === "ok" ? true : okRaw === "false" || okRaw === "failed" ? false : undefined;
    const status = ["pending", "retrying", "delivered", "dead"].includes(statusRaw)
      ? statusRaw
      : statusRaw === "ok"
        ? "delivered"
        : statusRaw === "failed"
          ? "dead"
          : undefined;
    const cursor = c.req.query("cursor") || undefined;
    const limitRaw = c.req.query("limit");
    const page = await notesStore.listDeliveriesPage({
      ok: status ? undefined : ok ?? (statusRaw === "ok" ? true : statusRaw === "failed" ? false : undefined),
      status,
      targetType: c.req.query("target_type") || c.req.query("targetType") || undefined,
      targetId: c.req.query("target_id") || c.req.query("targetId") || undefined,
      event: c.req.query("event") || undefined,
      recordId: c.req.query("record_id") || c.req.query("recordId") || undefined,
      cursor,
      limit: cursor || limitRaw ? (limitRaw ? Number(limitRaw) : 50) : 100,
    });
    return c.json({ deliveries: await redactDeliveriesForRequest(c, page.deliveries), nextCursor: page.nextCursor });
  });

  app.post("/api/webhooks/deliveries/:id/retry", async (c) => {
    try {
      const delivery = await notesStore.retryDelivery(c.req.param("id"));
      const [redacted] = await redactDeliveriesForRequest(c, [delivery]);
      return c.json({ delivery: redacted });
    } catch (err) {
      if (isVersionConflictError(err)) return scopedStoreError(c, err, "Retry failed");
      return routeError(c, err, "Retry failed");
    }
  });

  app.post("/api/webhooks/deliveries/replay-failed", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { targetId?: string; target_id?: string };
      const deliveries = await notesStore.replayFailedDeliveries(body.targetId || body.target_id || c.req.query("target_id") || undefined);
      return c.json({ deliveries: await redactDeliveriesForRequest(c, deliveries) });
    } catch (err) {
      if (isVersionConflictError(err)) return scopedStoreError(c, err, "Replay failed");
      return c.json({ error: err instanceof Error ? err.message : "Replay failed" }, 400);
    }
  });

  app.get("/api/labels", async (c) => c.json({ labels: await notesStore.listLabels() }));

  app.post("/api/labels", async (c) => {
    try {
      const body = (await c.req.json()) as { name?: string };
      const label = await notesStore.createLabel(String(body.name ?? ""));
      return c.json({ label }, 201);
    } catch (err) {
      return routeError(c, err, "Failed to create label");
    }
  });

  app.patch("/api/labels/:name", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const labels = await notesStore.listLabels();
      const name = decodeURIComponent(c.req.param("name")).trim().toLowerCase();
      if (!labels.some((item) => item.name === name)) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      const label = await notesStore.renameLabel(name, String(body.name ?? ""), expectedVersion);
      setEtag(c, label.version);
      return c.json({ label });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to rename label");
    }
  });

  app.delete("/api/labels/:name", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const labels = await notesStore.listLabels();
      const name = decodeURIComponent(c.req.param("name")).trim().toLowerCase();
      if (!labels.some((item) => item.name === name)) return notFound(c);
      const expectedVersion = expectedVersionFrom(c, body);
      if (expectedVersion == null) return versionRequired(c);
      await notesStore.deleteLabel(name, expectedVersion);
      return c.json({ ok: true });
    } catch (err) {
      return scopedStoreError(c, err, "Failed to delete label");
    }
  });

  app.get("/api/audit", async (c) => {
    try {
      const header = c.req.header("x-open-mcp-space")?.trim() || "";
      const spaceId = !header ? null : header === "board" ? "board" : header;
      const resolved = spaceId && spaceId !== "board" ? await resolveSpaceRef(db, spaceId) : null;
      if (spaceId && spaceId !== "board" && !resolved) {
        return c.json({ error: "not_found", code: "not_found" }, 404);
      }
      const page = await adminStore.listAudit({
        spaceId: spaceId === "board" ? "board" : resolved?.id ?? null,
        actor: c.req.query("actor") || undefined,
        action: c.req.query("action") || undefined,
        entity: c.req.query("entity") || undefined,
        from: c.req.query("from") || undefined,
        to: c.req.query("to") || undefined,
        cursor: c.req.query("cursor") || undefined,
        limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
      });
      return c.json({ rows: page.audit, audit: page.audit, nextCursor: page.nextCursor });
    } catch (err) {
      console.error("Audit list failed", err);
      return c.json({ error: "Failed to load audit log.", code: "audit_failed" }, 400);
    }
  });

  app.get("/api/changes", async (c) => {
    try {
      const result = await notesStore.listChanges({
        cursor: c.req.query("cursor") || undefined,
        assignedTo: c.req.query("assigned_to") || c.req.query("assignedTo") || undefined,
        label: c.req.query("label") || c.req.query("tag") || undefined,
        group: c.req.query("group") || c.req.query("group_id") || undefined,
        limit: c.req.query("limit") ? Number(c.req.query("limit")) : 50,
      });
      const scope = keyScopeOf((c as unknown as { get: (k: string) => unknown }).get("apiKey") as Parameters<typeof keyScopeOf>[0]);
      if (!scope) return c.json(result);
      const projects = await notesStore.listProjects(true);
      const changes = [];
      for (const change of result.changes) {
        const note = await notesStore.getNoteById(change.recordId);
        if (note && noteVisible(note, scope, projects)) changes.push(change);
      }
      return c.json({ ...result, changes });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to list changes" }, 400);
    }
  });

  app.get("/api/first-run", async (c) => c.json(await readFirstRunState(db)));

  app.patch("/api/first-run", async (c) => {
    try {
      const body = (await c.req.json()) as { status?: unknown; step?: unknown; memberId?: unknown; keyId?: unknown; resume?: unknown };
      if (body.resume !== undefined && typeof body.resume !== "boolean") return invalidBoolean(c, "resume");
      if (body.status !== undefined && typeof body.status !== "string") return invalidInput(c, "status");
      if (body.step !== undefined && typeof body.step !== "string") return invalidInput(c, "step");
      if (body.memberId !== undefined && body.memberId !== null && typeof body.memberId !== "string") return invalidInput(c, "memberId");
      if (body.keyId !== undefined && body.keyId !== null && typeof body.keyId !== "string") return invalidInput(c, "keyId");
      let statusValue = typeof body.status === "string" ? body.status : undefined;
      let stepValue = typeof body.step === "string" ? body.step : undefined;
      if (body.resume === true) {
        statusValue = "in_progress";
        stepValue = "resume";
      }
      const status = statusValue === "in_progress" || statusValue === "done" || statusValue === "skipped" ? statusValue : undefined;
      return c.json(await updateFirstRunState(db, {
        ...(status ? { status } : {}),
        ...(stepValue !== undefined ? { step: stepValue } : {}),
        ...(body.memberId !== undefined ? { memberId: typeof body.memberId === "string" ? body.memberId : null } : {}),
        ...(body.keyId !== undefined ? { keyId: typeof body.keyId === "string" ? body.keyId : null } : {}),
      }));
    } catch (err) {
      console.error("First-run update failed", err);
      return c.json({ error: "Could not update first run.", code: "first_run_failed" }, 400);
    }
  });

  app.get("/api/settings", async (c) => c.json({
    settings: {
      ...(await notesStore.getSettings()),
      publicUrl: (await adminStore.getSetting("public_url")) ?? "",
      backupSchedule: await backups.readSchedule(),
    },
    denylistWarning: denylistMirrorWarning(stateDir),
  }));

  app.get("/api/allowed-hosts", async (c) => {
    await refreshAdminState();
    return c.json({
      hosts: await adminStore.listAllowedHosts(),
      publicUrl: (await adminStore.getSetting("public_url")) ?? "",
      hostAllowlistPending: hostAllowlistPending(),
      hostAllowlistWarning: hostAllowlistPending()
        ? "Register the tailnet or Public URL host before phones can rely on the Host allowlist. Until then Board accepts any Host on this upgrade."
        : "",
    });
  });

  app.post("/api/allowed-hosts", async (c) => {
    try {
      const body = (await c.req.json()) as { host?: unknown; url?: unknown; confirm?: unknown };
      if (body.confirm !== true) return c.json({ error: "Confirm the host before registering it.", code: "confirm_required" }, 400);
      if (body.host !== undefined && typeof body.host !== "string") return invalidInput(c, "host");
      if (body.url !== undefined && typeof body.url !== "string") return invalidInput(c, "url");
      const parsed = parseAllowedHostInput((typeof body.url === "string" && body.url) || (typeof body.host === "string" ? body.host : ""));
      if ("error" in parsed) return c.json({ error: parsed.error, code: "invalid_host" }, 400);
      if (!parsed.https && !hostIsLoopback(parsed.host) && parsed.host !== "host.docker.internal") {
        return c.json({
          error: "A public host must use https. Registering it as http would lock out that host's browser writes.",
          code: "host_scheme_conflict",
        }, 409);
      }
      if (requestSchemeConflict(c, parsed.host, parsed.https)) return schemeConflictResponse(c);
      await adminStore.registerAllowedHost(parsed.host, parsed.https);
      await refreshAdminState();
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorLabel: "admin",
        action: "allowed_host_register",
        entityType: "allowed_host",
        entityId: parsed.host,
        summary: `Registered host ${parsed.host}.`,
      });
      return c.json({
        hosts: await adminStore.listAllowedHosts(),
        hostAllowlistPending: hostAllowlistPending(),
      });
    } catch (err) {
      console.error("Allowed-host registration failed", err);
      return c.json({ error: "Could not register host.", code: "host_register_failed" }, 400);
    }
  });

  app.patch("/api/public-url", async (c) => {
    try {
      const body = (await c.req.json()) as { publicUrl?: unknown; public_url?: unknown; confirmPublicUrl?: unknown };
      if (body.confirmPublicUrl !== true) {
        return c.json({ error: "Confirm the Public URL change. A wrong host can lock out browser sessions.", code: "confirm_required" }, 400);
      }
      if (body.publicUrl !== undefined && typeof body.publicUrl !== "string") return invalidInput(c, "publicUrl");
      if (body.public_url !== undefined && typeof body.public_url !== "string") return invalidInput(c, "public_url");
      const rawUrl = typeof body.publicUrl === "string" ? body.publicUrl : typeof body.public_url === "string" ? body.public_url : "";
      const next = normalizePublicUrl(rawUrl);
      if (next) {
        const parsed = new URL(next);
        const host = parsed.hostname.toLowerCase();
        const https = parsed.protocol === "https:";
        if (requestSchemeConflict(c, host, https)) return schemeConflictResponse(c);
      }
      await adminStore.setSetting("public_url", next);
      if (next) await registerAllowedHostFromUrl(adminStore, next);
      await refreshAdminState();
      await adminStore.recordAudit({
        actorType: "admin_session",
        actorLabel: "admin",
        action: "public_url_change",
        entityType: "settings",
        entityId: "public_url",
        summary: next ? `Public URL set to ${next}.` : "Public URL cleared.",
      });
      return c.json({ publicUrl: next, hostAllowlistPending: hostAllowlistPending() });
    } catch (err) {
      console.error("Public URL update failed", err);
      return c.json({ error: "Could not save Public URL.", code: "public_url_failed" }, 400);
    }
  });

  app.get("/api/backups", async (c) => c.json(await backups.list()));

  app.post("/api/backups", async (c) => {
    try {
      const backup = await backups.create("manual");
      return c.json({ backup }, 201);
    } catch (err) {
      console.error("Backup create failed", err);
      return c.json({ error: "Backup failed.", code: "backup_failed" }, 400);
    }
  });

  app.post("/api/backups/upload", bodyLimit({
    maxSize: BACKUP_UPLOAD_MAX_BYTES,
    onError: (c) => c.json({ error: `Backup upload exceeds the ${BACKUP_UPLOAD_MAX_BYTES} byte limit.` }, 413),
  }), async (c) => {
    try {
      const contentType = c.req.header("content-type") || "";
      let bytes: Buffer;
      if (contentType.includes("multipart/form-data")) {
        const body = await c.req.parseBody();
        const file = body.file ?? body.backup;
        if (!file || typeof file === "string") {
          return c.json({ error: "Backup file is required." }, 400);
        }
        bytes = Buffer.from(await file.arrayBuffer());
      } else {
        bytes = Buffer.from(await c.req.arrayBuffer());
      }
      if (bytes.length > BACKUP_UPLOAD_MAX_BYTES) {
        return c.json({ error: `Backup upload exceeds the ${BACKUP_UPLOAD_MAX_BYTES} byte limit.` }, 413);
      }
      const uploaded = await backups.upload(bytes);
      return c.json(uploaded);
    } catch (err) {
      if (err instanceof BackupError) {
        return c.json({ error: err.code, code: err.code }, 400);
      }
      console.error("Backup upload failed", err);
      return c.json({ error: "upload_failed", code: "upload_failed" }, 400);
    }
  });

  app.get("/api/backups/:id/download", async (c) => {
    try {
      const path = await backups.filePath(c.req.param("id"));
      const record = await backups.find(c.req.param("id"));
      const body = readFileSync(path);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${record?.filename || "backup.json"}"`,
        },
      });
    } catch (err) {
      console.error("Backup download failed", err);
      return c.json({ error: "Backup not found.", code: "not_found" }, 404);
    }
  });

  app.post("/api/backups/:id/restore", async (c) => {
    try {
      const dryRun = c.req.query("dry_run") === "1" || c.req.query("dry_run") === "true";
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await backups.restore(c.req.param("id"), {
        dryRun,
        confirm: body.confirm === true,
        keepKeysInactive: Boolean(body.keepKeysInactive ?? body.keep_keys_inactive),
        revokeAllRestoredKeys: Boolean(body.revokeAllRestoredKeys ?? body.revoke_all_restored_keys),
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof RestoreConflictError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 409);
      }
      if (err instanceof BackupError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 400);
      }
      console.error("[open-mcp] Backup restore failed:", err);
      return c.json({ error: "restore_failed", code: "restore_failed" }, 400);
    }
  });

  app.post("/api/backups/:id/restore-cancel", async (c) => {
    try {
      await backups.cancelPreview(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      console.error("Backup restore cancel failed", err);
      return c.json({ error: "Could not cancel restore.", code: "restore_cancel_failed" }, 400);
    }
  });

  app.delete("/api/backups/:id", async (c) => {
    try {
      const confirm = c.req.query("confirm") === "1" || c.req.query("confirm") === "true";
      await backups.delete(c.req.param("id"), confirm);
      return c.json({ ok: true });
    } catch (err) {
      console.error("Backup delete failed", err);
      return c.json({ error: "Could not delete backup.", code: "backup_delete_failed" }, 400);
    }
  });

  app.post("/api/webhooks/revoke-grandfathered-lan-http", async (c) => {
    try {
      const result = await notesStore.revokeGrandfatheredLanHttp();
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to revoke grandfathered LAN HTTP" }, 400);
    }
  });

  app.patch("/api/settings", async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      if (body.timezone !== undefined && typeof body.timezone !== "string") return invalidInput(c, "timezone");
      const settings = await notesStore.updateSettings({
        ...(body.allowLanHttp !== undefined || body.allow_lan_http !== undefined
          ? { allowLanHttp: Boolean(body.allowLanHttp ?? body.allow_lan_http) }
          : {}),
        ...(body.revokeGrandfatheredLanHttp !== undefined || body.revoke_grandfathered_lan_http !== undefined
          ? { revokeGrandfatheredLanHttp: Boolean(body.revokeGrandfatheredLanHttp ?? body.revoke_grandfathered_lan_http) }
          : {}),
        ...(body.webhookMaxAttempts !== undefined || body.webhook_max_attempts !== undefined
          ? { webhookMaxAttempts: Number(body.webhookMaxAttempts ?? body.webhook_max_attempts) }
          : {}),
        ...(body.webhookRetryMs !== undefined || body.webhook_retry_ms !== undefined
          ? { webhookRetryMs: Number(body.webhookRetryMs ?? body.webhook_retry_ms) }
          : {}),
        ...(body.webhookMaxAgeMs !== undefined || body.webhook_max_age_ms !== undefined
          ? { webhookMaxAgeMs: Number(body.webhookMaxAgeMs ?? body.webhook_max_age_ms) }
          : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone as string } : {}),
        ...(body.timezoneConfirmed !== undefined || body.timezone_confirmed !== undefined
          ? { timezoneConfirmed: Boolean(body.timezoneConfirmed ?? body.timezone_confirmed) }
          : {}),
      });
      const interval = body.backupInterval ?? body.backup_interval;
      const retention = (body.backupRetention ?? body.backup_retention) as Record<string, unknown> | undefined;
      const backupSchedule = interval !== undefined || retention
        ? await backups.updateSchedule({
            ...(interval !== undefined ? { interval: String(interval) as "off" | "hourly" | "daily" } : {}),
            ...(retention ? { retention: {
              scheduled: Number(retention.scheduled),
              manual: Number(retention.manual),
              pre_restore: Number(retention.pre_restore ?? retention.preRestore),
            } } : {}),
            confirmRetention: Boolean(body.confirmRetention ?? body.confirm_retention),
          })
        : await backups.readSchedule();
      return c.json({
        settings: {
          ...settings,
          publicUrl: (await adminStore.getSetting("public_url")) ?? "",
          backupSchedule,
        },
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Failed to update settings" }, 400);
    }
  });

  app.get("/oauth-consent.css", (c) => {
    const candidates = [
      resolve(process.cwd(), "public/oauth-consent.css"),
      resolve(process.cwd(), "dist/client/oauth-consent.css"),
      resolve(process.cwd(), "apps/server/public/oauth-consent.css"),
    ];
    const file = candidates.find((path) => existsSync(path));
    if (!file) return c.text("Not found", 404);
    return c.body(readFileSync(file), 200, { "Content-Type": "text/css; charset=utf-8" });
  });

  // ---- Static Client UI (built Vite SPA) ----
  const clientDistDir = overrides.clientDistDir ?? resolve(process.cwd(), "dist/client");
  if (existsSync(clientDistDir)) {
    app.get("*", (c) => {
      const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
      const safeRel = reqPath.replace(/^\/+/, "").replace(/\.\./g, "");
      const candidate = join(clientDistDir, safeRel);
      const missingAsset = /\.[a-z0-9]+$/i.test(safeRel) && safeRel !== "index.html";
      const target = existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : missingAsset
          ? ""
          : join(clientDistDir, "index.html");
      if (!target) return c.text("Not found", 404);
      if (!existsSync(target)) return c.text("Not found", 404);
      const ext = extname(target);
      const content = readFileSync(target);
      return new Response(content, {
        status: 200,
        headers: {
          "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
          "Content-Security-Policy": CONTENT_SECURITY_POLICY,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "X-Frame-Options": "DENY",
          "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        },
      });
    });
  } else {
    app.get("/", (c) =>
      c.html(
        `<!doctype html><html><head><link rel="stylesheet" href="/oauth-consent.css"></head><body class="fallback"><h1>${escapeHtml(config.serverName)}</h1><p>MCP endpoint is live at <code>/mcp</code>. Build the web UI with <code>pnpm build</code> or run Vite dev server.</p></body></html>`,
      ),
    );
  }

  const sweepMs = Number(process.env.OPEN_MCP_SLA_SWEEP_MS ?? 60_000);
  const sweepTimer =
    Number.isFinite(sweepMs) && sweepMs > 0
      ? setInterval(() => {
          void (async () => {
            for (const space of await listSpaces(db)) {
              await runWithSpace(space.id, () => notesStore.sweepOverdue());
            }
          })().catch(() => undefined);
        }, sweepMs)
      : undefined;
  if (sweepTimer && typeof sweepTimer === "object" && "unref" in sweepTimer) {
    sweepTimer.unref();
  }

  const mirrorFlushMs = Number(process.env.OPEN_MCP_MIRROR_FLUSH_MS ?? 300_000);
  let mirrorFlushRunning = false;
  const mirrorTimer =
    Number.isFinite(mirrorFlushMs) && mirrorFlushMs > 0
      ? setInterval(() => {
          if (mirrorFlushRunning) return;
          mirrorFlushRunning = true;
          try {
            flushMirrorQueue(mirrorCtx);
          } finally {
            mirrorFlushRunning = false;
          }
        }, mirrorFlushMs)
      : undefined;
  if (mirrorTimer && typeof mirrorTimer === "object" && "unref" in mirrorTimer) {
    mirrorTimer.unref();
  }

  const backupTimer = setInterval(() => {
    void backups.runScheduledIfDue().catch(() => undefined);
  }, 60_000);
  if (typeof backupTimer === "object" && "unref" in backupTimer) {
    backupTimer.unref();
  }

  return {
    app,
    db,
    keyStore,
    oauthStore,
    notesStore,
    registry,
    bus,
    adminStore,
    get hasUiPassword() {
      return hasUiPassword;
    },
    get openAdminDisabled() {
      return openAdminDisabled;
    },
    async close() {
      if (sweepTimer) clearInterval(sweepTimer);
      if (mirrorTimer) clearInterval(mirrorTimer);
      clearInterval(backupTimer);
      await notesStore.close();
      await db.close();
    },
  };
}
