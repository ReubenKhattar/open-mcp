import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("cursor pagination", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      hookSecret: "pagination-test-hook-key",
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

  it("pages records, comments, and audit with opaque cursors", async () => {
    for (let i = 0; i < 3; i += 1) {
      await json("/api/board", { method: "POST", body: JSON.stringify({ title: `Paged ${i}`, kind: "task" }) });
    }
    const first = await json("/api/board?limit=2");
    expect(first.res.status).toBe(200);
    expect((first.body.notes as unknown[]).length).toBe(2);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await json(`/api/board?limit=2&cursor=${encodeURIComponent(String(first.body.nextCursor))}`);
    expect((second.body.notes as { id: string }[]).some((note) => (first.body.notes as { id: string }[]).some((row) => row.id === note.id))).toBe(false);

    const noteId = (first.body.notes as { id: string }[])[0]!.id;
    for (let i = 0; i < 3; i += 1) {
      const current = await json(`/api/board/${noteId}`);
      const version = (current.body.note as { version: number }).version;
      const commented = await json(`/api/board/${noteId}/comment`, {
        method: "POST",
        headers: { "If-Match": `"${version}"` },
        body: JSON.stringify({ comment: `c${i}` }),
      });
      expect(commented.res.status).toBe(200);
    }
    const activity = await json(`/api/board/${noteId}/activity?limit=2`);
    expect((activity.body.activity as unknown[]).length).toBe(2);
    expect(activity.body.nextCursor).toBeTruthy();

    const audit = await instance.app.request("http://127.0.0.1:3000/api/audit?limit=2", {
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
      },
    });
    expect(audit.status).toBe(200);
    const auditBody = await audit.json() as { audit: unknown[]; nextCursor: string | null };
    expect(Array.isArray(auditBody.audit)).toBe(true);
  });
});
