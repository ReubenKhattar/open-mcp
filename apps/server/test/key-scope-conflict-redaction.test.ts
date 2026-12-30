import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD } from "./admin-auth.js";
import { adminJson, createKey, keyJson, mcpCall, startScopeApp } from "./key-scope-helpers.js";

const HIDDEN_TITLE = "private payroll ledger";

describe("scoped conflict responses hide linked records", () => {
  let instance: OpenMcpAppInstance;
  let visibleId: string;
  let hiddenId: string;
  let writeToken: string;
  let openToken: string;

  beforeAll(async () => {
    instance = await startScopeApp();
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "pub" }) });
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "payroll" }) });
    const visible = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Public conflict card", body: "visible", tags: ["pub"], kind: "task" }),
    });
    visibleId = (visible.body.note as { id: string }).id;
    const hidden = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: HIDDEN_TITLE,
        body: "classified",
        tags: ["payroll"],
        kind: "task",
        status: "open",
      }),
    });
    hiddenId = (hidden.body.note as { id: string }).id;
    await adminJson(instance, `/api/board/${visibleId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "related_to" }),
    });
    await adminJson(instance, `/api/board/${visibleId}/links`, {
      method: "POST",
      body: JSON.stringify({ toId: hiddenId, kind: "blocked_by" }),
    });
    const scoped = await createKey(instance, { label: "pub-writer", access: "write", labelNames: ["pub"] });
    writeToken = scoped.token;
    const open = await createKey(instance, { label: "open-writer", access: "write" });
    openToken = open.token;
  });

  afterAll(async () => {
    await instance.close();
  });

  function leaksHidden(payload: unknown): boolean {
    const text = JSON.stringify(payload);
    return text.includes(hiddenId) || text.includes(HIDDEN_TITLE);
  }

  it("redacts a stale REST PATCH current payload to match GET", async () => {
    const before = await keyJson(instance, writeToken, `/api/board/${visibleId}`);
    expect(before.res.status).toBe(200);
    expect(leaksHidden(before.body)).toBe(false);
    const version = (before.body.note as { version: number }).version;
    await adminJson(instance, `/api/board/${visibleId}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "admin bumped the public card" }),
    });
    const stale = await keyJson(instance, writeToken, `/api/board/${visibleId}`, {
      method: "PATCH",
      headers: { "If-Match": `"${version}"` },
      body: JSON.stringify({ title: "stale public title" }),
    });
    expect(stale.res.status).toBe(409);
    const current = stale.body.current as {
      relatedTo: { id: string; title: string; status: string; kind: string }[];
      blockedBy: { id: string }[];
      subtaskCount: number;
      openBlockerCount: number;
    };
    expect(leaksHidden(stale.body)).toBe(false);
    expect(current.relatedTo.map((item) => item.id)).not.toContain(hiddenId);
    expect(current.blockedBy.map((item) => item.id)).not.toContain(hiddenId);
    const got = await keyJson(instance, writeToken, `/api/board/${visibleId}`);
    const note = got.body.note as { subtaskCount: number; openBlockerCount: number; relatedTo: unknown[]; blockedBy: unknown[] };
    expect(current.subtaskCount).toBe(note.subtaskCount);
    expect(current.openBlockerCount).toBe(note.openBlockerCount);
    expect(current.relatedTo).toEqual(note.relatedTo);
    expect(current.blockedBy).toEqual(note.blockedBy);
  });

  it("redacts a stale MCP update_note conflict and leaves an unscoped key the full current", async () => {
    const got = await keyJson(instance, writeToken, `/api/board/${visibleId}`);
    const version = (got.body.note as { version: number }).version;
    await adminJson(instance, `/api/board/${visibleId}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "second admin bump" }),
    });
    const stale = await mcpCall(instance, writeToken, "update_note", {
      id: visibleId,
      title: "stale mcp title",
      expected_version: version,
    });
    expect(stale.body.error?.code).toBe(-32009);
    expect(leaksHidden(stale.body.error)).toBe(false);
    const current = (stale.body.error?.data as { current?: { relatedTo?: { id: string }[]; blockedBy?: { id: string }[] } }).current;
    expect(current?.relatedTo?.map((item) => item.id) ?? []).not.toContain(hiddenId);
    expect(current?.blockedBy?.map((item) => item.id) ?? []).not.toContain(hiddenId);

    const adminGot = await adminJson(instance, `/api/board/${visibleId}`);
    const adminVersion = (adminGot.body.note as { version: number }).version;
    await adminJson(instance, `/api/board/${visibleId}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "third admin bump" }),
    });
    const adminStale = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_PASSWORD}`, "X-Open-MCP-Space": "spc_default" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_note",
          arguments: { id: visibleId, title: "admin stale", expected_version: adminVersion, space: "spc_default" },
        },
      }),
    });
    const adminBody = (await adminStale.json()) as { error?: { code?: number; data?: { current?: { relatedTo?: { id: string; title: string }[] } } } };
    expect(adminBody.error?.code).toBe(-32009);
    expect(adminBody.error?.data?.current?.relatedTo?.some((item) => item.id === hiddenId && item.title === HIDDEN_TITLE)).toBe(true);

    const openGot = await keyJson(instance, openToken, `/api/board/${visibleId}`);
    const openVersion = (openGot.body.note as { version: number }).version;
    await adminJson(instance, `/api/board/${visibleId}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "fourth admin bump" }),
    });
    const openStale = await keyJson(instance, openToken, `/api/board/${visibleId}`, {
      method: "PATCH",
      headers: { "If-Match": `"${openVersion}"` },
      body: JSON.stringify({ title: "open stale" }),
    });
    expect(openStale.res.status).toBe(409);
    expect(JSON.stringify(openStale.body.current)).toContain(hiddenId);
    expect(JSON.stringify(openStale.body.current)).toContain(HIDDEN_TITLE);
  });

  it("returns 404 for a missing label before a missing version", async () => {
    const missing = await instance.app.request("http://127.0.0.1:3000/api/labels/no-such-label", {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_PASSWORD}`, "X-Open-MCP-Space": "spc_default" },
      body: JSON.stringify({ name: "renamed" }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found", code: "not_found" });

    const missingDelete = await instance.app.request("http://127.0.0.1:3000/api/labels/no-such-label", {
      method: "DELETE",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_PASSWORD}`, "X-Open-MCP-Space": "spc_default" },
    });
    expect(missingDelete.status).toBe(404);

    const present = await instance.app.request("http://127.0.0.1:3000/api/labels/pub", {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_ADMIN_PASSWORD}`, "X-Open-MCP-Space": "spc_default" },
      body: JSON.stringify({ name: "pub" }),
    });
    expect(present.status).toBe(428);
  });
});
