import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import {
  adminJson,
  createKey,
  keyJson,
  mcpCall,
  seedWorkSpace,
  startScopeApp,
  WORK_SPACE_ID,
} from "./key-scope-helpers.js";

describe("admin-only export import purge and adversarial key scopes", () => {
  let instance: OpenMcpAppInstance;
  let writeToken: string;
  let writeKeyId: string;
  let readToken: string;
  let workNoteId: string;
  let defaultNoteId: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    await seedWorkSpace(instance);
    const writer = await createKey(instance, { label: "adv-writer" });
    writeToken = writer.token;
    writeKeyId = writer.id;
    readToken = (await createKey(instance, { label: "adv-reader", access: "read" })).token;

    const local = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Default adversarial", tags: ["alpha"] }),
    });
    defaultNoteId = (local.body.note as { id: string }).id;

    const work = await adminJson(instance, "/api/board", {
      method: "POST",
      space: WORK_SPACE_ID,
      body: JSON.stringify({ title: "Work adversarial unique-work-probe", tags: ["alpha"] }),
    });
    workNoteId = (work.body.note as { id: string }).id;
  });

  afterAll(async () => {
    await instance.close();
  });

  it("rejects export, import, and purge for read-write keys and read-only keys", async () => {
    const exportWrite = await keyJson(instance, writeToken, "/api/board/export");
    expect(exportWrite.res.status).toBe(403);
    expect(exportWrite.body).toMatchObject({ code: "admin_required" });

    const importWrite = await keyJson(instance, writeToken, "/api/board/import", {
      method: "POST",
      body: JSON.stringify({ notes: [] }),
    });
    expect(importWrite.res.status).toBe(403);
    expect(importWrite.body.code).toBe("admin_required");

    await adminJson(instance, `/api/board/${defaultNoteId}/trash`, { method: "POST", body: "{}" });
    const purgeWrite = await keyJson(instance, writeToken, `/api/board/${defaultNoteId}`, { method: "DELETE" });
    expect(purgeWrite.res.status).toBe(403);
    expect(purgeWrite.body.code).toBe("admin_required");
    await adminJson(instance, `/api/board/${defaultNoteId}/restore`, { method: "POST", body: "{}" });

    const exportRead = await keyJson(instance, readToken, "/api/board/export");
    expect(exportRead.res.status).toBe(403);
    expect(exportRead.body.code).toBe("scope_read_only");

    const mcpExport = await mcpCall(instance, writeToken, "export_board");
    expect(mcpExport.body.error?.data?.code).toBe("admin_required");
    const mcpImport = await mcpCall(instance, writeToken, "import_board", { notes: [] });
    expect(mcpImport.body.error?.data?.code).toBe("admin_required");
    const mcpPurge = await mcpCall(instance, writeToken, "purge_note", { id: defaultNoteId });
    expect(mcpPurge.body.error?.data?.code).toBe("admin_required");
    const mcpPurgeRead = await mcpCall(instance, readToken, "purge_note", { id: defaultNoteId });
    expect(mcpPurgeRead.body.error?.data?.code).toBe("scope_read_only");
  });

  it("returns 404 not_found when a key probes a cross-Space id", async () => {
    const rest = await keyJson(instance, writeToken, `/api/board/${workNoteId}`);
    expect(rest.res.status).toBe(404);
    expect(rest.body).toEqual({ error: "not_found", code: "not_found" });
    expect(JSON.stringify(rest.body)).not.toMatch(/Work adversarial|spc_work|another Space/i);

    const activity = await keyJson(instance, writeToken, `/api/board/${workNoteId}/activity`);
    expect(activity.res.status).toBe(404);
    expect(activity.body).toEqual({ error: "not_found", code: "not_found" });

    const mcp = await mcpCall(instance, writeToken, "get_note", { id: workNoteId });
    expect(mcp.body.error?.code).toBe(-32004);
    expect(mcp.body.error?.message).toBe("Not found.");
    expect(JSON.stringify(mcp.body)).not.toContain("unique-work-probe");

    const otherSpace = await mcpCall(instance, writeToken, "list_notes", { space: WORK_SPACE_ID });
    expect(otherSpace.body.error?.code).toBe(-32004);
  });

  it("rejects scope escalation attempts from a key", async () => {
    const patch = await keyJson(instance, writeToken, `/api/keys/${writeKeyId}`, {
      method: "PATCH",
      body: JSON.stringify({ access: "write", projectIds: [], labelNames: [] }),
    });
    expect(patch.res.status).toBe(403);
    expect(patch.body.code).toBe("admin_required");

    const mint = await keyJson(instance, writeToken, "/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "escalated", access: "write" }),
    });
    expect(mint.res.status).toBe(403);
    expect(mint.body.code).toBe("admin_required");

    const mcpUpdate = await mcpCall(instance, writeToken, "update_api_key", {
      id: writeKeyId,
      access: "write",
      projectIds: [],
      labelNames: [],
    });
    expect(mcpUpdate.body.error?.data?.code).toBe("admin_required");

    const listed = await adminJson(instance, "/api/keys");
    const key = (listed.body.keys as { id: string; access: string }[]).find((item) => item.id === writeKeyId);
    expect(key?.access).toBe("write");
  });

  it("ignores a tampered Space header on a bound key", async () => {
    const tampered = await keyJson(instance, writeToken, "/api/board", { space: WORK_SPACE_ID });
    expect(tampered.res.status).toBe(200);
    const ids = ((tampered.body.notes as { id: string }[]) ?? []).map((note) => note.id);
    expect(ids).toContain(defaultNoteId);
    expect(ids).not.toContain(workNoteId);
    expect(JSON.stringify(tampered.body)).not.toContain("unique-work-probe");

    const boardHeader = await keyJson(instance, writeToken, "/api/board", { space: "board" });
    expect(boardHeader.res.status).toBe(200);
    expect(JSON.stringify(boardHeader.body)).not.toContain("unique-work-probe");

    const unknown = await keyJson(instance, writeToken, `/api/board/${workNoteId}`, { space: "spc_default" });
    expect(unknown.res.status).toBe(404);
    expect(unknown.body).toEqual({ error: "not_found", code: "not_found" });
  });

  it("returns 401 for a missing or unknown key", async () => {
    const missing = await instance.app.request("http://127.0.0.1:3000/api/board");
    expect(missing.status).toBe(401);
    const unknown = await keyJson(instance, "omcp_not_a_real_key", "/api/board");
    expect(unknown.res.status).toBe(401);
  });

  it("copies Space and scopes when a key is rotated", async () => {
    const project = await adminJson(instance, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Rotate Scope" }),
    });
    const projectId = (project.body.project as { id: string }).id;
    const original = await createKey(instance, {
      label: "rotate-me",
      access: "read",
      projectIds: [projectId],
      labelNames: ["alpha"],
    });
    const rotated = await adminJson(instance, `/api/keys/${original.id}/rotate`, { method: "POST", body: "{}" });
    expect(rotated.res.status).toBe(201);
    const next = rotated.body.key as {
      access: string;
      projectIds: string[];
      labelNames: string[];
      spaceId: string;
    };
    expect(next.access).toBe("read");
    expect(next.projectIds).toEqual([projectId]);
    expect(next.labelNames).toEqual(["alpha"]);
    expect(next.spaceId).toBe("spc_default");
  });

  it("writes an audit row when a key scope changes", async () => {
    const created = await createKey(instance, { label: "audit-scope", access: "write" });
    const patched = await adminJson(instance, `/api/keys/${created.id}`, {
      method: "PATCH",
      body: JSON.stringify({ access: "read" }),
    });
    expect(patched.res.status).toBe(200);
    const audit = await adminJson(instance, "/api/audit");
    if (audit.res.status === 200) {
      expect(JSON.stringify(audit.body)).toMatch(/scope change/i);
    } else {
      const rows = await instance.db.query<{ action: string; entity_id: string }>(
        "select action, entity_id from admin_audit_log where entity_id = $1",
        [created.id],
      );
      expect(rows.rows.some((row) => row.action === "scope change")).toBe(true);
    }
  });
});
