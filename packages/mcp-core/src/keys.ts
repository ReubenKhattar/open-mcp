import { randomUUID } from "node:crypto";
import { randomToken, sha256Hex } from "./crypto.js";
import type { DbClient } from "./db.js";
import { currentSpaceId, DEFAULT_SPACE_ID } from "./space.js";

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
  memberId: string | null;
  spaceId: string;
}

export interface CreatedApiKey {
  key: ApiKeyRecord;
  token: string;
}

export interface RotatedApiKey extends CreatedApiKey {
  oldKeyStillActive: boolean;
  oldKeyId: string;
  oldKeyPrefix: string;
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
  member_id?: string | null;
  space_id?: string | null;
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
    memberId: row.member_id?.trim() ? row.member_id : null,
    spaceId: row.space_id?.trim() || DEFAULT_SPACE_ID,
  };
}

const KEY_COLUMNS = "*";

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
  constructor(
    private readonly db: DbClient,
    private readonly revocation?: { stateDir: string; hookKey?: string; mirrorDir?: string },
  ) {}

  async createKey(input: {
    label: string;
    note?: string;
    createdBy?: string;
    memberId?: string | null;
    spaceId?: string;
  }): Promise<CreatedApiKey> {
    const label = input.label.trim().slice(0, 80);
    if (!label) throw new Error("Key label is required");
    const note = (input.note ?? "").trim().slice(0, 240);
    const createdBy = (input.createdBy ?? "").trim().slice(0, 120);
    const memberId = (input.memberId ?? "").trim().slice(0, 120) || null;
    const spaceId = (input.spaceId ?? "").trim() || currentSpaceId();

    const id = randomUUID();
    const token = randomToken("omcp_", 24);
    const tokenHash = sha256Hex(token);
    const tokenPrefix = token.slice(0, 12);

    let res;
    try {
      res = await this.db.query<KeyRow>(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, member_id, space_id)
         values ($1, $2, $3, $4, $5, 'active', $6, $7, $8)
         returning ${KEY_COLUMNS}`,
        [id, label, note, tokenHash, tokenPrefix, createdBy, memberId, spaceId],
      );
    } catch {
      res = await this.db.query<KeyRow>(
        `insert into mcp_keys (id, label, note, token_hash, token_prefix, status, created_by, member_id)
         values ($1, $2, $3, $4, $5, 'active', $6, $7)
         returning ${KEY_COLUMNS}`,
        [id, label, note, tokenHash, tokenPrefix, createdBy, memberId],
      );
    }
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
    const space = currentSpaceId();
    try {
      const res = await this.db.query<KeyRow>(
        `select ${KEY_COLUMNS}
         from mcp_keys
         where space_id = $1
         order by case when status = 'active' then 0 else 1 end, created_at desc`,
        [space],
      );
      return res.rows.map(toKeyRecord);
    } catch {
      const res = await this.db.query<KeyRow>(
        `select ${KEY_COLUMNS}
         from mcp_keys
         order by case when status = 'active' then 0 else 1 end, created_at desc`,
      );
      return res.rows.map(toKeyRecord);
    }
  }

  async rotateKey(id: string, actor = "admin"): Promise<RotatedApiKey | null> {
    const existing = await this.db.query<KeyRow>(
      `select ${KEY_COLUMNS} from mcp_keys where id = $1 and space_id = $2 limit 1`,
      [id, currentSpaceId()],
    );
    const row = existing.rows[0];
    if (!row || row.status !== "active") return null;
    const current = toKeyRecord(row);
    const created = await this.createKey({
      label: current.label,
      note: current.note,
      createdBy: actor,
      memberId: current.memberId,
      spaceId: current.spaceId,
    });
    await this.copyKeyScopes(current.id, created.key.id);
    await this.logEvent({
      keyId: current.id,
      keyLabel: current.label,
      kind: "rotated",
      actor,
      ok: true,
      spaceId: current.spaceId,
    });
    return {
      ...created,
      oldKeyStillActive: true,
      oldKeyId: current.id,
      oldKeyPrefix: current.tokenPrefix,
    };
  }

  async revokeKey(id: string, actor = "admin"): Promise<ApiKeyRecord | null> {
    if (this.revocation) {
      let existing;
    try {
      existing = await this.db.query<{ id: string; token_hash: string }>(
        "select id, token_hash from mcp_keys where id = $1 and status = 'active' and space_id = $2",
        [id, currentSpaceId()],
      );
    } catch {
      existing = await this.db.query<{ id: string; token_hash: string }>(
        "select id, token_hash from mcp_keys where id = $1 and status = 'active'",
        [id],
      );
    }
      const row = existing.rows[0];
      if (!row) return null;
      const { appendRevocations } = await import("./denylist.js");
      appendRevocations(this.revocation, [{ id: row.id, tokenHash: row.token_hash }]);
    }
    let res;
    try {
      res = await this.db.query<KeyRow>(
        `update mcp_keys
         set status = 'revoked', revoked_at = now()
         where id = $1 and status = 'active' and space_id = $2
         returning ${KEY_COLUMNS}`,
        [id, currentSpaceId()],
      );
    } catch {
      res = await this.db.query<KeyRow>(
        `update mcp_keys
         set status = 'revoked', revoked_at = now()
         where id = $1 and status = 'active'
         returning ${KEY_COLUMNS}`,
        [id],
      );
    }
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
    if (this.revocation) {
      const { denylistHas, readDenylist } = await import("./denylist.js");
      if (denylistHas(readDenylist(this.revocation.stateDir), "", tokenHash)) return null;
    }
    const res = await this.db.query<KeyRow>(
      `update mcp_keys
       set last_used_at = now()
       where token_hash = $1 and status = 'active'
       returning ${KEY_COLUMNS}`,
      [tokenHash],
    );
    return res.rows[0] ? toKeyRecord(res.rows[0]) : null;
  }

  async updateKey(
    id: string,
    input: { note?: string; memberId?: string | null },
    actor = "admin",
  ): Promise<ApiKeyRecord | null> {
    let existing;
    try {
      existing = await this.db.query<KeyRow>(
        `select ${KEY_COLUMNS} from mcp_keys where id = $1 and space_id = $2 limit 1`,
        [id, currentSpaceId()],
      );
    } catch {
      existing = await this.db.query<KeyRow>(
        `select ${KEY_COLUMNS} from mcp_keys where id = $1 limit 1`,
        [id],
      );
    }
    const row = existing.rows[0];
    if (!row) return null;
    const nextNote = input.note !== undefined ? input.note.trim().slice(0, 240) : row.note;
    const nextMemberId =
      input.memberId !== undefined ? ((input.memberId ?? "").trim().slice(0, 120) || null) : (row.member_id ?? null);
    const res = await this.db.query<KeyRow>(
      `update mcp_keys
       set note = $2, member_id = $3
       where id = $1
       returning ${KEY_COLUMNS}`,
      [id, nextNote, nextMemberId],
    );
    const key = toKeyRecord(res.rows[0]);
    await this.logEvent({
      keyId: key.id,
      keyLabel: key.label,
      kind: "updated",
      actor,
      ok: true,
    });
    return key;
  }

  private async copyKeyScopes(fromId: string, toId: string): Promise<void> {
    try {
      await this.db.query(
        `update mcp_keys as dest
            set access = src.access,
                project_ids = src.project_ids,
                label_names = src.label_names,
                restriction_mode = src.restriction_mode
           from mcp_keys as src
          where dest.id = $1 and src.id = $2`,
        [toId, fromId],
      );
    } catch {
      // Scope columns are added by PR 4. Rotation still keeps Space and member binding.
    }
  }

  async unbindMember(memberId: string): Promise<void> {
    const trimmed = memberId.trim();
    if (!trimmed) return;
    await this.db.query("update mcp_keys set member_id = null where member_id = $1", [trimmed]);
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
    spaceId?: string;
  }): Promise<void> {
    const values = [
      randomUUID(),
      input.keyId,
      (input.keyLabel ?? "").slice(0, 80),
      input.kind.slice(0, 40),
      (input.tool ?? "").slice(0, 80),
      input.ok ?? null,
      (input.error ?? "").slice(0, 300),
      (input.target ?? "").slice(0, 200),
      (input.actor ?? "").slice(0, 120),
    ];
    try {
      await this.db.query(
        `insert into mcp_key_events (id, key_id, key_label, kind, tool, ok, error, target, actor, space_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [...values, input.spaceId?.trim() || currentSpaceId()],
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/space_id/i.test(message)) throw err;
      await this.db.query(
        `insert into mcp_key_events (id, key_id, key_label, kind, tool, ok, error, target, actor)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        values,
      );
    }
  }

  async listEvents(options: { keyId?: string; limit?: number } = {}): Promise<KeyAuditEvent[]> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const space = currentSpaceId();
    if (options.keyId) {
      try {
        const res = await this.db.query<EventRow>(
          `select e.id, e.key_id, e.key_label, e.at, e.kind, e.tool, e.ok, e.error, e.target, e.actor
           from mcp_key_events e
           join mcp_keys k on k.id = e.key_id
           where e.key_id = $1 and k.space_id = $2
           order by e.at desc
           limit $3`,
          [options.keyId, space, limit],
        );
        return res.rows.map(toEventRecord);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!/space_id/i.test(message)) throw err;
      }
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
    try {
      const res = await this.db.query<EventRow>(
        `select e.id, e.key_id, e.key_label, e.at, e.kind, e.tool, e.ok, e.error, e.target, e.actor
         from mcp_key_events e
         join mcp_keys k on k.id = e.key_id
         where k.space_id = $1
         order by e.at desc
         limit $2`,
        [space, limit],
      );
      return res.rows.map(toEventRecord);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/space_id/i.test(message)) throw err;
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
