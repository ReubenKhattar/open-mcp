import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";
import { adminRequest } from "./if-match.js";

describe("REST version conflicts", () => {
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

  async function json(path: string, init?: RequestInit & { skipVersion?: boolean }) {
    return adminRequest(instance, path, init);
  }

  it("returns version and ETag on GET, 428 when If-Match is missing, and 409 with the current record", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "ETag card", body: "one", kind: "task" }),
    });
    const note = created.body.note as { id: string; version: number };
    expect(note.version).toBe(1);

    const fetched = await json(`/api/board/${note.id}`);
    expect(fetched.res.headers.get("etag")).toBe(`"${note.version}"`);
    expect((fetched.body.note as { version: number }).version).toBe(1);

    const missing = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      body: JSON.stringify({ body: "two" }),
    });
    expect(missing.res.status).toBe(428);
    expect(missing.body).toEqual({ error: "Version required.", code: "version_required" });

    const first = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": '"1"' },
      body: JSON.stringify({ body: "two" }),
    });
    expect(first.res.status).toBe(200);
    expect((first.body.note as { version: number }).version).toBe(2);

    const stale = await json(`/api/board/${note.id}`, {
      method: "PATCH",
      skipVersion: true,
      headers: { "If-Match": '"1"' },
      body: JSON.stringify({ body: "three" }),
    });
    expect(stale.res.status).toBe(409);
    expect(stale.body.error).toBe("Version conflict.");
    expect(stale.body.code).toBe("version_conflict");
    expect((stale.body.current as { id: string; body: string; version: number }).id).toBe(note.id);
    expect((stale.body.current as { body: string }).body).toBe("two");
    expect((stale.body.current as { version: number }).version).toBe(2);
  });

  it("returns MCP -32009 with data.current for a stale expected_version", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "MCP 409", body: "one", kind: "note" }),
    });
    const note = created.body.note as { id: string; version: number };
    const key = await json("/api/keys", { method: "POST", body: JSON.stringify({ label: "version-bot" }) });
    const token = key.body.token as string;
    await json(`/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "two" }),
    });
    const mcp = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "update_note", arguments: { id: note.id, body: "three", expected_version: note.version } },
      }),
    });
    const payload = (await mcp.json()) as {
      error?: { code: number; message: string; data?: { current?: { id: string; version: number; body: string } } };
    };
    expect(payload.error?.code).toBe(-32009);
    expect(payload.error?.message).toBe("Version conflict: current version is 2. Reload and retry.");
    expect(payload.error?.data?.current?.id).toBe(note.id);
    expect(payload.error?.data?.current?.body).toBe("two");
  });

  it("lets read, search, and create proceed without a version", async () => {
    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Exempt create", kind: "note" }),
    });
    expect(created.res.status).toBe(201);
    const listed = await json("/api/board");
    expect(listed.res.status).toBe(200);
    const note = created.body.note as { id: string };
    const fetched = await json(`/api/board/${note.id}`);
    expect(fetched.res.status).toBe(200);
  });
});
