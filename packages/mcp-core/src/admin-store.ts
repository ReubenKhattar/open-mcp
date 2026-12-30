import { randomBytes } from "node:crypto";
import { sha256Hex, timingSafeEqualStr } from "./crypto.js";
import type { DbClient } from "./db.js";
import {
  adminPasswordNeedsRehash,
  hashAdminPassword,
  verifyAdminPassword,
} from "./admin-password.js";

export const ADMIN_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const SETUP_CODE_TTL_MS = 10 * 60 * 1000;
export const SETUP_GRANT_TTL_MS = 10 * 60 * 1000;
export const OPEN_ADMIN_DISABLED_KEY = "open_admin_disabled";
export const ALLOWED_HOSTS_KEY = "allowed_hosts";
export const INSTALL_KIND_KEY = "install_kind";
export const FIRST_RUN_KEY = "first_run";

export interface AllowedHostRecord {
  host: string;
  https: boolean;
}

export interface AdminSessionRecord {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string;
}

export interface AdminAuditInput {
  spaceId?: string;
  actorType: "admin_session" | "admin_token" | "mcp_token" | "api_key";
  actorId?: string;
  actorLabel?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  summary: string;
}

function newId(prefix: string): string {
  return `${prefix}${randomBytes(12).toString("hex")}`;
}

function asIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

export class AdminStore {
  constructor(private readonly db: DbClient) {}

  async getSetting(key: string): Promise<string | null> {
    try {
      const res = await this.db.query<{ value: string }>(
        "select value from board_settings where key = $1",
        [key],
      );
      return res.rows[0]?.value ?? null;
    } catch {
      return null;
    }
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.query(
      `insert into board_settings (key, value, updated_at) values ($1, $2, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [key, value],
    );
  }

  async isOpenAdminDisabled(): Promise<boolean> {
    const value = (await this.getSetting(OPEN_ADMIN_DISABLED_KEY))?.trim().toLowerCase();
    return value === "1" || value === "true" || value === "yes";
  }

  async disableOpenAdmin(): Promise<void> {
    await this.setSetting(OPEN_ADMIN_DISABLED_KEY, "true");
  }

  async getPasswordHash(): Promise<string | null> {
    const res = await this.db.query<{ password_hash: string }>("select password_hash from admin_password where id = 'ui'");
    return res.rows[0]?.password_hash?.trim() || null;
  }

  async hasUiPassword(): Promise<boolean> {
    return Boolean(await this.getPasswordHash());
  }

  async setPasswordHash(hash: string): Promise<void> {
    await this.db.query(
      `insert into admin_password (id, password_hash, updated_at) values ('ui', $1, now())
       on conflict (id) do update set password_hash = excluded.password_hash, updated_at = now()`,
      [hash],
    );
  }

  async clearPasswordHash(): Promise<void> {
    await this.db.query("delete from admin_password where id = 'ui'");
  }

  async verifyUiPassword(password: string): Promise<boolean> {
    const hash = await this.getPasswordHash();
    if (!hash) return false;
    const ok = await verifyAdminPassword(password, hash);
    if (ok && adminPasswordNeedsRehash(hash)) {
      await this.setPasswordHash(await hashAdminPassword(password));
    }
    return ok;
  }

  async createSession(input: { userAgent?: string; ttlMs?: number } = {}): Promise<{ id: string; token: string; expiresAt: Date }> {
    const id = newId("ses_");
    const token = randomBytes(32).toString("base64url");
    const ttlMs = input.ttlMs && input.ttlMs > 0 ? input.ttlMs : ADMIN_SESSION_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);
    await this.db.query(
      `insert into admin_sessions (id, token_hash, created_at, last_seen_at, expires_at, user_agent)
       values ($1, $2, now(), now(), $3, $4)`,
      [id, sha256Hex(token), expiresAt.toISOString(), (input.userAgent ?? "").slice(0, 300)],
    );
    return { id, token, expiresAt };
  }

  async findValidSession(token: string): Promise<AdminSessionRecord | null> {
    if (!token) return null;
    const hash = sha256Hex(token);
    const res = await this.db.query<{
      id: string;
      token_hash: string;
      created_at: unknown;
      last_seen_at: unknown;
      expires_at: unknown;
      user_agent: string;
    }>(
      `select id, token_hash, created_at, last_seen_at, expires_at, user_agent
         from admin_sessions where token_hash = $1`,
      [hash],
    );
    const row = res.rows[0];
    if (!row || !timingSafeEqualStr(row.token_hash, hash)) return null;
    const expiresAt = new Date(asIso(row.expires_at)).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      await this.db.query("delete from admin_sessions where id = $1", [row.id]);
      return null;
    }
    await this.db.query("update admin_sessions set last_seen_at = now() where id = $1", [row.id]);
    return {
      id: row.id,
      createdAt: asIso(row.created_at),
      lastSeenAt: asIso(row.last_seen_at),
      expiresAt: asIso(row.expires_at),
      userAgent: row.user_agent ?? "",
    };
  }

  async listSessions(): Promise<AdminSessionRecord[]> {
    await this.db.query("delete from admin_sessions where expires_at <= now()");
    const res = await this.db.query<{
      id: string;
      created_at: unknown;
      last_seen_at: unknown;
      expires_at: unknown;
      user_agent: string;
    }>(
      `select id, created_at, last_seen_at, expires_at, user_agent
         from admin_sessions order by last_seen_at desc`,
    );
    return res.rows.map((row) => ({
      id: row.id,
      createdAt: asIso(row.created_at),
      lastSeenAt: asIso(row.last_seen_at),
      expiresAt: asIso(row.expires_at),
      userAgent: row.user_agent ?? "",
    }));
  }

  async deleteSessionByToken(token: string): Promise<void> {
    if (!token) return;
    await this.db.query("delete from admin_sessions where token_hash = $1", [sha256Hex(token)]);
  }

  async deleteSessionById(id: string): Promise<void> {
    await this.db.query("delete from admin_sessions where id = $1", [id]);
  }

  async deleteAllSessions(): Promise<void> {
    await this.db.query("delete from admin_sessions");
  }

  async deleteOtherSessions(keepId: string): Promise<void> {
    await this.db.query("delete from admin_sessions where id <> $1", [keepId]);
  }

  async createSetupCode(): Promise<{ code: string; expiresAt: Date }> {
    const code = randomBytes(9).toString("base64url");
    const expiresAt = new Date(Date.now() + SETUP_CODE_TTL_MS);
    await this.db.query("delete from admin_setup_codes where expires_at <= now() or consumed_at is not null");
    await this.db.query(
      `insert into admin_setup_codes (id, code_hash, expires_at, created_at)
       values ($1, $2, $3, now())`,
      [newId("scode_"), sha256Hex(code), expiresAt.toISOString()],
    );
    return { code, expiresAt };
  }

  async consumeSetupCode(code: string): Promise<{ grantToken: string; expiresAt: Date } | null> {
    const trimmed = code.trim();
    if (!trimmed) return null;
    return this.db.withTransaction(async (tx) => {
      const hash = sha256Hex(trimmed);
      const found = await tx.query<{ id: string }>(
        `select id from admin_setup_codes
          where code_hash = $1
            and consumed_at is null
            and expires_at > now()
          for update`,
        [hash],
      );
      const row = found.rows[0];
      if (!row) return null;
      const outstanding = await tx.query<{ id: string }>(
        `select id from admin_setup_grants
          where code_id = $1
            and consumed_at is null
            and expires_at > now()`,
        [row.id],
      );
      if (outstanding.rows[0]) return null;
      const grantToken = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + SETUP_GRANT_TTL_MS);
      await tx.query(
        `insert into admin_setup_grants (id, code_id, expires_at, created_at)
         values ($1, $2, $3, now())`,
        [sha256Hex(grantToken), row.id, expiresAt.toISOString()],
      );
      return { grantToken, expiresAt };
    });
  }

  async findValidGrant(grantToken: string): Promise<{ id: string; codeId: string } | null> {
    if (!grantToken) return null;
    const hash = sha256Hex(grantToken);
    const res = await this.db.query<{ id: string; code_id: string; expires_at: unknown; consumed_at: unknown }>(
      `select id, code_id, expires_at, consumed_at from admin_setup_grants where id = $1`,
      [hash],
    );
    const row = res.rows[0];
    if (!row || row.consumed_at) return null;
    if (!timingSafeEqualStr(row.id, hash)) return null;
    if (new Date(asIso(row.expires_at)).getTime() <= Date.now()) return null;
    return { id: row.id, codeId: row.code_id };
  }

  async saveFirstPassword(input: {
    password: string;
    grantToken?: string;
    userAgent?: string;
    sessionTtlMs?: number;
  }): Promise<{ sessionToken: string; sessionId: string }> {
    const hash = await hashAdminPassword(input.password);
    return this.db.withTransaction(async (tx) => {
      const store = new AdminStore(tx);
      if (await store.hasUiPassword()) {
        throw new Error("An admin password is already set.");
      }
      if (input.grantToken) {
        const grant = await store.findValidGrant(input.grantToken);
        if (!grant) throw new Error("Setup grant is missing, used, or expired.");
        const consumed = await tx.query(
          `update admin_setup_grants set consumed_at = now()
             where id = $1 and consumed_at is null returning id`,
          [grant.id],
        );
        if (!consumed.rowCount) throw new Error("Setup grant is missing, used, or expired.");
        const codeConsumed = await tx.query(
          `update admin_setup_codes set consumed_at = now()
             where id = $1 and consumed_at is null returning id`,
          [grant.codeId],
        );
        if (!codeConsumed.rowCount) throw new Error("Setup grant is missing, used, or expired.");
      }
      await store.setPasswordHash(hash);
      await store.disableOpenAdmin();
      await store.deleteAllSessions();
      const session = await store.createSession({ userAgent: input.userAgent, ttlMs: input.sessionTtlMs });
      return { sessionToken: session.token, sessionId: session.id };
    });
  }

  async changePassword(input: {
    currentSessionId: string;
    newPassword: string;
  }): Promise<void> {
    const hash = await hashAdminPassword(input.newPassword);
    await this.db.withTransaction(async (tx) => {
      const store = new AdminStore(tx);
      await store.setPasswordHash(hash);
      await store.disableOpenAdmin();
      await store.deleteOtherSessions(input.currentSessionId);
    });
  }

  async recover(): Promise<void> {
    await this.db.withTransaction(async (tx) => {
      const store = new AdminStore(tx);
      await store.clearPasswordHash();
      await store.deleteAllSessions();
      await store.recordAudit({
        actorType: "admin_token",
        actorLabel: "admin-recover",
        action: "recovery",
        entityType: "admin_password",
        summary: "Cleared the UI password hash and signed out every session. Open admin stays disabled.",
      });
    });
  }

  async listAllowedHosts(): Promise<AllowedHostRecord[]> {
    const raw = await this.getSetting(ALLOWED_HOSTS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as AllowedHostRecord[];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((item) => ({ host: String(item.host ?? "").trim().toLowerCase(), https: Boolean(item.https) }))
        .filter((item) => item.host);
    } catch {
      return [];
    }
  }

  async registerAllowedHost(host: string, https: boolean): Promise<void> {
    const normalized = host.trim().toLowerCase();
    if (!normalized) return;
    const current = await this.listAllowedHosts();
    const next = current.filter((item) => item.host !== normalized);
    next.push({ host: normalized, https });
    await this.setSetting(ALLOWED_HOSTS_KEY, JSON.stringify(next));
  }

  async clearAllowedHosts(): Promise<void> {
    await this.setSetting(ALLOWED_HOSTS_KEY, JSON.stringify([]));
    // A saved Public URL re-registers its host on the next read, including a scheme
    // that locks out the origin the operator is actually using. Recovery clears both.
    await this.setSetting("public_url", "");
  }

  async recordAudit(input: AdminAuditInput): Promise<void> {
    try {
      await this.db.query(
        `insert into admin_audit_log
           (id, space_id, at, actor_type, actor_id, actor_label, action, entity_type, entity_id, summary)
         values ($1, $2, now(), $3, $4, $5, $6, $7, $8, $9)`,
        [
          newId("aud_"),
          input.spaceId?.trim() || "board",
          input.actorType,
          input.actorId ?? "",
          input.actorLabel ?? "",
          input.action,
          input.entityType ?? "",
          input.entityId ?? "",
          input.summary.slice(0, 500),
        ],
      );
    } catch {
      // Audit table may be absent on an intermediate schema. Keep the hook silent.
    }
  }

  async auditTableExists(): Promise<boolean> {
    try {
      await this.db.query("select 1 from admin_audit_log limit 1");
      return true;
    } catch {
      return false;
    }
  }

  async listAudit(input: {
    spaceId?: string | null;
    actor?: string;
    action?: string;
    entity?: string;
    from?: string;
    to?: string;
    cursor?: string;
    limit?: number;
  } = {}): Promise<{ audit: AdminAuditRecord[]; nextCursor: string | null }> {
    const space = input.spaceId?.trim() || "*";
    const limitRaw = Number(input.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 50;
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (input.spaceId?.trim()) {
      params.push(input.spaceId.trim());
      clauses.push(`space_id = $${params.length}`);
    }
    if (input.actor?.trim()) {
      params.push(`%${input.actor.trim().toLowerCase()}%`);
      clauses.push(`(lower(actor_label) like $${params.length} or lower(actor_id) like $${params.length} or lower(actor_type) like $${params.length})`);
    }
    if (input.action?.trim()) {
      params.push(input.action.trim());
      clauses.push(`action = $${params.length}`);
    }
    if (input.entity?.trim()) {
      params.push(input.entity.trim());
      clauses.push(`(entity_type = $${params.length} or entity_id = $${params.length})`);
    }
    if (input.from?.trim()) {
      params.push(input.from.trim());
      clauses.push(`at >= $${params.length}`);
    }
    if (input.to?.trim()) {
      params.push(input.to.trim());
      clauses.push(`at <= $${params.length}`);
    }
    const cursor = decodeAuditCursor(input.cursor, space);
    if (cursor) {
      params.push(cursor.at, cursor.id);
      clauses.push(`(at < $${params.length - 1} or (at = $${params.length - 1} and id < $${params.length}))`);
    }
    params.push(limit + 1);
    const where = clauses.length ? `where ${clauses.join(" and ")}` : "";
    const res = await this.db.query<AdminAuditRow>(
      `select * from admin_audit_log ${where} order by at desc, id desc limit $${params.length}`,
      params,
    );
    const extra = res.rows.length > limit;
    const rows = extra ? res.rows.slice(0, limit) : res.rows;
    const last = rows[rows.length - 1];
    return {
      audit: rows.map(toAuditRecord),
      nextCursor: extra && last ? encodeAuditCursor({ space, id: last.id, at: asIso(last.at) }) : null,
    };
  }
}

export interface AdminAuditRecord {
  id: string;
  spaceId: string;
  space_id: string;
  at: string;
  actorType: string;
  actor_type: string;
  actorId: string;
  actor_id: string;
  actorLabel: string;
  actor_label: string;
  action: string;
  entityType: string;
  entity_type: string;
  entityId: string;
  entity_id: string;
  summary: string;
}

interface AdminAuditRow {
  id: string;
  space_id: string;
  at: string | Date;
  actor_type: string;
  actor_id: string;
  actor_label: string;
  action: string;
  entity_type: string;
  entity_id: string;
  summary: string;
}

function toAuditRecord(row: AdminAuditRow): AdminAuditRecord {
  return {
    id: row.id,
    spaceId: row.space_id,
    space_id: row.space_id,
    at: asIso(row.at),
    actorType: row.actor_type,
    actor_type: row.actor_type,
    actorId: row.actor_id,
    actor_id: row.actor_id,
    actorLabel: row.actor_label,
    actor_label: row.actor_label,
    action: row.action,
    entityType: row.entity_type,
    entity_type: row.entity_type,
    entityId: row.entity_id,
    entity_id: row.entity_id,
    summary: row.summary,
  };
}

function encodeAuditCursor(input: { space: string; id: string; at: string }): string {
  return Buffer.from(JSON.stringify({ v: 1, ...input }), "utf8").toString("base64url");
}

function decodeAuditCursor(raw: string | undefined, space: string): { id: string; at: string } | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as { v?: number; space?: string; id?: string; at?: string };
    if (parsed.v !== 1 || !parsed.id || !parsed.at || parsed.space !== space) throw new Error("Invalid cursor");
    return { id: parsed.id, at: parsed.at };
  } catch {
    throw new Error("Invalid cursor");
  }
}

export async function boardHasExistingData(db: DbClient): Promise<boolean> {
  const tables = ["board_notes", "mcp_keys", "directory_members"];
  for (const table of tables) {
    try {
      const res = await db.query<{ count: string }>(`select count(*)::text as count from ${table}`);
      if (Number(res.rows[0]?.count ?? 0) > 0) return true;
    } catch {
      // Table may not exist yet on a brand-new database.
    }
  }
  return false;
}

export async function ensureInstallMarkers(store: AdminStore, hadData: boolean): Promise<"fresh" | "upgrade"> {
  const existing = (await store.getSetting(INSTALL_KIND_KEY))?.trim();
  const kind = existing === "fresh" || existing === "upgrade" ? existing : hadData ? "upgrade" : "fresh";
  if (!existing) await store.setSetting(INSTALL_KIND_KEY, kind);
  const firstRun = await store.getSetting(FIRST_RUN_KEY);
  if (!firstRun) {
    const payload = kind === "upgrade"
      ? { status: "done", step: "done", memberId: null, keyId: null, updatedAt: new Date().toISOString() }
      : { status: "in_progress", step: "A", memberId: null, keyId: null, updatedAt: new Date().toISOString() };
    await store.setSetting(FIRST_RUN_KEY, JSON.stringify(payload));
  }
  return kind;
}

export async function registerAllowedHostFromUrl(store: AdminStore, url: string | undefined): Promise<void> {
  const trimmed = url?.trim();
  if (!trimmed) return;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return;
    await store.registerAllowedHost(parsed.hostname, parsed.protocol === "https:");
  } catch {
    // Ignore invalid URLs. Setup and env validation happen elsewhere.
  }
}
