import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("PR6 REST API, SSE, bulk, and links", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    process.env.OPEN_MCP_SLA_SWEEP_MS = "0";
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: "unit-test-secret-encryption-key-2026",
      adminPassword: TEST_ADMIN_PASSWORD,
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  async function json(path: string, init?: RequestInit) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      ...init,
      headers: { ...adminHeaders(), ...(init?.headers ?? {}) },
    });
    return { res, body: (await res.json()) as Record<string, unknown> };
  }

  it("emits SSE invalidation events on REST and MCP mutations", async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const res = await instance.app.request("http://127.0.0.1:3000/api/events", {
      signal: controller.signal,
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const pump = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        events.push(decoder.decode(value));
        if (events.join("").includes("event: board")) break;
      }
    })();

    await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "SSE card", kind: "task", body: "live" }),
    });
    await Promise.race([pump, new Promise((resolve) => setTimeout(resolve, 2000))]);
    controller.abort();
    expect(events.join("")).toContain("event: board");
  });

  it("creates parent/links, due dates, bulk updates, and overdue sweep", async () => {
    const parent = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "API parent", kind: "task" }),
    });
    const parentId = (parent.body.note as { id: string }).id;
    const child = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "API child",
        kind: "task",
        parent_id: parentId,
        due_at: "2020-01-01T00:00:00.000Z",
        sla_at: "2020-01-02T00:00:00.000Z",
      }),
    });
    expect(child.res.status).toBe(201);
    const childNote = child.body.note as { id: string; parentId: string; dueAt: string };
    expect(childNote.parentId).toBe(parentId);
    expect(childNote.dueAt).toContain("2020-01-01");

    const blocker = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "API blocker", kind: "task" }),
    });
    const blockerId = (blocker.body.note as { id: string }).id;
    const linked = await json(`/api/board/${childNote.id}/links`, {
      method: "POST",
      body: JSON.stringify({ to_id: blockerId, kind: "blocked_by" }),
    });
    expect(linked.res.status).toBe(201);

    const cycle = await json(`/api/board/${blockerId}/links`, {
      method: "POST",
      body: JSON.stringify({ to_id: childNote.id, kind: "blocked_by" }),
    });
    expect(cycle.res.status).toBe(400);

    await json(`/api/board/${blockerId}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
    const activity = await json(`/api/board/${childNote.id}/activity`);
    const items = activity.body.activity as { kind: string }[];
    expect(items.some((item) => item.kind === "blocker_resolved")).toBe(true);

    const bulk = await json("/api/board/bulk", {
      method: "POST",
      body: JSON.stringify({ ids: [childNote.id], status: "blocked" }),
    });
    expect(bulk.res.status).toBe(200);
    expect((bulk.body.notes as { status: string }[])[0]?.status).toBe("blocked");

    const sweep = await json("/api/board/sweep-overdue", { method: "POST", body: "{}" });
    expect(sweep.res.status).toBe(200);
    const again = await json("/api/board/sweep-overdue", { method: "POST", body: "{}" });
    expect((again.body.recordIds as string[]).includes(childNote.id)).toBe(false);
  });
});
