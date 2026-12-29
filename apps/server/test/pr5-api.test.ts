import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("PR5 REST API", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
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

  it("lists activity, binds keys, manages group rosters, and retries deliveries", async () => {
    const received: { auth?: string; body: Record<string, unknown> }[] = [];
    let status = 500;
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>,
        });
        res.writeHead(status, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const directory = await json("/api/directory");
      const owner = (directory.body.members as { id: string; handle: string; kind: string }[]).find((m) => m.kind === "user")!;
      const bot = await json("/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "API Bot",
          handle: "api-bot",
          kind: "bot",
          webhookUrl: `http://127.0.0.1:${port}/bot`,
          webhookSecret: "api-bot-secret",
        }),
      });
      const botId = (bot.body.member as { id: string }).id;

      const key = await json("/api/keys", {
        method: "POST",
        body: JSON.stringify({ label: "api-bot", memberId: botId }),
      });
      expect(key.res.status).toBe(201);
      expect((key.body.key as { memberId: string }).memberId).toBe(botId);
      expect(JSON.stringify(key.body)).not.toContain("api-bot-secret");

      const patched = await json(`/api/keys/${(key.body.key as { id: string }).id}`, {
        method: "PATCH",
        body: JSON.stringify({ memberId: owner.id }),
      });
      expect((patched.body.key as { memberId: string }).memberId).toBe(owner.id);

      const group = await json("/api/groups", {
        method: "POST",
        body: JSON.stringify({ name: "API Group", webhookUrl: `http://127.0.0.1:${port}/group` }),
      });
      const groupId = (group.body.group as { id: string }).id;
      const added = await json(`/api/groups/${groupId}/members`, {
        method: "POST",
        body: JSON.stringify({ memberId: botId }),
      });
      expect(added.res.status).toBe(201);
      const listedGroups = await json("/api/groups");
      const listed = (listedGroups.body.groups as { id: string; members: { id: string }[] }[]).find((g) => g.id === groupId);
      expect(listed?.members.some((m) => m.id === botId)).toBe(true);

      const created = await json("/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: "API activity",
          body: "hello",
          kind: "task",
          assignedToId: botId,
          actor_id: owner.id,
        }),
      });
      const noteId = (created.body.note as { id: string }).id;
      await json(`/api/board/${noteId}/comment`, {
        method: "POST",
        body: JSON.stringify({ comment: "A work note", actor_id: owner.id }),
      });
      const activity = await json(`/api/board/${noteId}/activity`);
      const kinds = (activity.body.activity as { kind: string }[]).map((item) => item.kind);
      expect(kinds).toContain("created");
      expect(kinds).toContain("comment");

      await instance.notesStore.flushNotifications();
      const deliveries = await json("/api/webhooks/deliveries?status=failed");
      expect(JSON.stringify(deliveries.body)).not.toContain("api-bot-secret");
      const failed = (deliveries.body.deliveries as { id: string; ok: boolean }[]).find((d) => !d.ok);
      expect(failed).toBeTruthy();

      status = 200;
      const retried = await json(`/api/webhooks/deliveries/${failed!.id}/retry`, { method: "POST", body: "{}" });
      expect((retried.body.delivery as { ok: boolean }).ok).toBe(true);

      const ping = await json(`/api/groups/${groupId}/test-webhook`, { method: "POST", body: "{}" });
      expect(ping.body.ok).toBe(true);

      const project = await json("/api/projects", { method: "POST", body: JSON.stringify({ name: "Temp Proj" }) });
      const projectId = (project.body.project as { id: string }).id;
      const updated = await json(`/api/projects/${projectId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "Renamed Proj", description: "edited" }),
      });
      expect((updated.body.project as { name: string }).name).toBe("Renamed Proj");

      await json(`/api/groups/${groupId}/members/${botId}`, { method: "DELETE" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("attributes MCP mutations from a bound API key", async () => {
    const directory = await json("/api/directory");
    const owner = (directory.body.members as { id: string; handle: string; kind: string }[]).find((m) => m.kind === "user")!;
    const created = await json("/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: "owner-key", memberId: owner.id }),
    });
    const token = created.body.token as string;
    const note = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "MCP bind", body: "x", kind: "task", actor_id: owner.id }),
    });
    const noteId = (note.body.note as { id: string }).id;
    const mcp = await instance.app.request("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "add_comment", arguments: { id: noteId, comment: "from bound key" } },
      }),
    });
    expect(mcp.status).toBe(200);
    const activity = await json(`/api/board/${noteId}/activity`);
    const comment = (activity.body.activity as { kind: string; actorId: string }[]).find((item) => item.kind === "comment");
    expect(comment?.actorId).toBe(owner.id);
  });
});
