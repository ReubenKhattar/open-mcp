import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("board admin REST API", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  async function json(path: string, init?: RequestInit) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...init,
      headers: { ...adminHeaders({ "X-Open-MCP-Space": "spc_default" }), ...(init?.headers ?? {}) },
    });
    return { res, body: await res.json() as Record<string, unknown> };
  }

  it("creates a record with priority and reads it back by id", async () => {
    await json("/api/groups", { method: "POST", body: JSON.stringify({ name: "Engineering" }) });
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Patch auth redirect",
        body: "Investigate callback loop.\n- [ ] Repro locally\n- [ ] Patch redirect",
        kind: "handoff",
        audience: "Engineering",
        project: "Inbox",
        priority: "high",
      }),
    });
    expect(created.res.status).toBe(201);
    const note = created.body.note as { id: string; priority: string; status: string; spaceId: string; spaceSlug: string };
    expect(note.priority).toBe("high");
    expect(note.status).toBe("open");
    expect(note.spaceId).toBe("spc_default");
    expect(note.spaceSlug).toBe("default");

    const fetched = await json(`/api/board/${note.id}`);
    expect(fetched.res.status).toBe(200);
    expect((fetched.body.note as { title: string; spaceId: string; spaceSlug: string }).title).toBe("Patch auth redirect");
    expect((fetched.body.note as { spaceId: string }).spaceId).toBe("spc_default");
    expect((fetched.body.note as { spaceSlug: string }).spaceSlug).toBe("default");
  });

  it("accepts in_progress and reopen status aliases", async () => {
    const listed = await json("/api/board");
    const notes = listed.body.notes as { id: string; title: string; spaceId: string; spaceSlug: string }[];
    const note = notes.find((n) => n.title === "Patch auth redirect");
    expect(note).toBeTruthy();
    expect(note?.spaceId).toBe("spc_default");
    expect(note?.spaceSlug).toBe("default");

    const claimed = await json(`/api/board/${note!.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "in_progress", claimedBy: "web-ui", priority: "critical" }),
    });
    expect(claimed.res.status).toBe(200);
    expect((claimed.body.note as { spaceId: string; spaceSlug: string }).spaceId).toBe("spc_default");
    expect((claimed.body.note as { spaceSlug: string }).spaceSlug).toBe("default");
    expect((claimed.body.note as { status: string; priority: string; claimedBy: string }).status).toBe("claimed");
    expect((claimed.body.note as { priority: string }).priority).toBe("critical");

    const done = await json(`/api/board/${note!.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "done" }),
    });
    expect((done.body.note as { status: string }).status).toBe("done");

    const reopened = await json(`/api/board/${note!.id}/reopen`, { method: "POST" });
    expect(reopened.res.status).toBe(200);
    expect((reopened.body.note as { spaceId: string; spaceSlug: string }).spaceSlug).toBe("default");
    expect((reopened.body.note as { status: string; claimedBy: string }).status).toBe("open");
    expect((reopened.body.note as { claimedBy: string }).claimedBy).toBe("");
  });

  it("saves interactive checklist body updates", async () => {
    const listed = await json("/api/board");
    const notes = listed.body.notes as { id: string; title: string; body: string }[];
    const note = notes.find((n) => n.title === "Patch auth redirect")!;
    const nextBody = note.body.replace("- [ ] Repro locally", "- [x] Repro locally");
    const patched = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      body: JSON.stringify({ body: nextBody }),
    });
    expect((patched.body.note as { body: string }).body).toContain("- [x] Repro locally");
  });
});
