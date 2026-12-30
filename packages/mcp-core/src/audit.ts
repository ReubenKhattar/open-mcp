import { randomUUID } from "node:crypto";
import type { DbClient } from "./db.js";
import { AUDIT_BOARD_SCOPE } from "./space.js";

export interface AdminAuditInput {
  spaceId?: string;
  actorType: "admin_session" | "admin_token" | "mcp_token" | "api_key";
  actorId?: string;
  actorLabel?: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary: string;
}

export async function writeAdminAudit(db: DbClient, input: AdminAuditInput): Promise<void> {
  await db.query(
    `insert into admin_audit_log (id, space_id, actor_type, actor_id, actor_label, action, entity_type, entity_id, summary)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      randomUUID(),
      (input.spaceId ?? AUDIT_BOARD_SCOPE).trim() || AUDIT_BOARD_SCOPE,
      input.actorType,
      (input.actorId ?? "").slice(0, 120),
      (input.actorLabel ?? "").slice(0, 120),
      input.action.slice(0, 80),
      input.entityType.slice(0, 80),
      (input.entityId ?? "").slice(0, 120),
      input.summary.slice(0, 500),
    ],
  );
}
