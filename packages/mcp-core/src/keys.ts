import { randomUUID } from "node:crypto";
import { randomToken, sha256Hex } from "./crypto.js";
import type { DbClient } from "./db.js";

export interface ApiKeyRecord {
  id: string;
  label: string;
  note: string;
  tokenPrefix: string;
  status: "active" | "revoked";
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiKey {
  key: ApiKeyRecord;
  token: string;
}

export interface KeyAuditEvent {
  id: string;
  keyId: string;
  keyLabel: string;
  at: string;
  kind: string;
  tool: string;
  ok: boolean | null;
  error: string;
  target: string;
  actor: string;
}

type KeyRow = {
  id: string;
  label: string;
  note: string;
  token_prefix: string;
  status: string;
  created_by: string;
  created_at: string | Date;
  last_used_at: string | Date | null;
  revoked_at: string | Date | null;
};

type EventRow = {
  id: string;
  key_id: string;
  key_label: string;
  at: string | Date;
  kind: string;
  tool: string;
  ok: boolean | null;
  error: string;
  target: string;
  actor: string;
};

function iso(value: string | Date | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toKeyRecord(row: KeyRow): ApiKeyRecord {
  return {
    id: row.id,
    label: row.label,
    note: row.note ?? "",
    tokenPrefix: row.token_prefix,
    status: row.status === "revoked" ? "revoked" : "active",
    createdBy: row.created_by ?? "",
    createdAt: iso(row.created_at),
    lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
    revokedAt: row.revoked_at ? iso(row.revoked_at) : null,
  };
}

function toEventRecord(row: EventRow): KeyAuditEvent {
  return {
    id: row.id,
    keyId: row.key_id,
    keyLabel: row.key_label ?? "",
    at: iso(row.at),
    kind: row.kind,
    tool: row.tool ?? "",
    ok: row.ok,
    error: row.error ?? "",
    target: row.target ?? "",
    actor: row.actor ?? "",
  };
}

export class ApiKeyStore {
  constructor(private readonly db: DbClient) {}

  async createKey(input: { label: string; note?: string; createdBy?: string }): Promise<CreatedApiKey> {
    const label = input.label.trim().slice(0, 80);
    if (!label) throw new Error("Key label is required");
    const note = (input.note ?? "").trim().slice(0, 240);
    const createdBy = (input.createdBy ?? "").trim().slice(0, 120);

    const id = randomUUID();
    const token = randomToken("omcp_", 24);
    const tokenHash = sha256Hex(token);
    const tokenPrefix = token.slice(0, 12);

    const res = await this.db.query<KeyRow>(
      `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by)
       values ($1, $2, $3, $4, $5, 'active', $6)
       returning id, label, note, token_prefix, status, created_by, created_at, last_used_at, revoked_at`,
      [id, label, note, tokenHash, tokenPrefix, createdBy],
    );
    const key = toKeyRecord(res.rows[0]);
    await this.logEvent({
      keyId: key.id,
      keyLabel: key.label,
      kind: "created",
      actor: createdBy || "admin",
      ok: true,
    });
    return { key, token };
  }

  async listKeys(): Promise<ApiKeyRecord[]> {
    const res = await this.db.query<KeyRow>(
      `select id, label, note, token_prefix, status, created_by, created_at, last_used_at, revoked_at
       from mcp_keys
       order by case when status = 'active' then 0 else 1 end, created_at desc`,
    );
    return res.rows.map(toKeyRecord);
  }

  async revokeKey(id: string, actor = "admin"): Promise<ApiKeyRecord | null> {
    const res = await this.db.query<KeyRow>(
      `update mcp_keys
       set status = 'revoked', revoked_at = now()
       where id = $1 and status = 'active'
       returning id, label, note, token_prefix, status, created_by, created_at, last_used_at, revoked_at`,
      [id],
    );
    const row = res.rows[0];
    if (!row) return null;
    const key = toKeyRecord(row);
    await this.logEvent({
      keyId: key.id,
      keyLabel: key.label,
      kind: "revoked",
      actor,
      ok: true,
    });
    return key;
  }

  async verifyToken(token: string): Promise<ApiKeyRecord | null> {
    const trimmed = token.trim();
    if (!trimmed.startsWith("omcp_")) return null;
    const tokenHash = sha256Hex(trimmed);
    const res = await this.db.query<KeyRow>(
      `update mcp_keys
       set last_used_at = now()
       where token_hash = $1 and status = 'active'
       returning id, label, note, token_prefix, status, created_by, created_at, last_used_at, revoked_at`,
      [tokenHash],
    );
    return res.rows[0] ? toKeyRecord(res.rows[0]) : null;
  }

  async logEvent(input: {
    keyId: string;
    keyLabel?: string;
    kind: string;
    tool?: string;
    ok?: boolean | null;
    error?: string;
    target?: string;
    actor?: string;
  }): Promise<void> {
    await this.db.query(
      `insert into mcp_key_events (id, key_id, key_label, kind, tool, ok, error, target, actor)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        randomUUID(),
        input.keyId,
        (input.keyLabel ?? "").slice(0, 80),
        input.kind.slice(0, 40),
        (input.tool ?? "").slice(0, 80),
        input.ok ?? null,
        (input.error ?? "").slice(0, 300),
        (input.target ?? "").slice(0, 200),
        (input.actor ?? "").slice(0, 120),
      ],
    );
  }

  async listEvents(options: { keyId?: string; limit?: number } = {}): Promise<KeyAuditEvent[]> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    if (options.keyId) {
      const res = await this.db.query<EventRow>(
        `select id, key_id, key_label, at, kind, tool, ok, error, target, actor
         from mcp_key_events
         where key_id = $1
         order by at desc
         limit $2`,
        [options.keyId, limit],
      );
      return res.rows.map(toEventRecord);
    }
    const res = await this.db.query<EventRow>(
      `select id, key_id, key_label, at, kind, tool, ok, error, target, actor
       from mcp_key_events
       order by at desc
       limit $1`,
      [limit],
    );
    return res.rows.map(toEventRecord);
  }
}
