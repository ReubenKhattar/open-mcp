import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

describe("directory REST API", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    const db = await createDbClient({ pgliteDataDir: "memory://" });
    instance = await createOpenMcpApp({
      db,
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      hookSecret: "unit-test-secret-encryption-key-2026",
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
    return { res, body: await res.json() as Record<string, unknown> };
  }

  it("seeds an owner on first boot and supports Directory CRUD without leaking secrets", async () => {
    const listed = await json("/api/directory");
    expect(listed.res.status).toBe(200);
    const members = listed.body.members as { handle: string; kind: string; hasWebhookSecret: boolean }[];
    expect(members.some((m) => m.kind === "user")).toBe(true);

    const created = await json("/api/directory", {
      method: "POST",
      body: JSON.stringify({
        name: "Alfred",
        kind: "bot",
        role: "Chief of Staff",
        webhookUrl: "http://127.0.0.1:9/alfred",
        webhookSecret: "never-return-this",
      }),
    });
    expect(created.res.status).toBe(201);
    const member = created.body.member as { id: string; handle: string; hasWebhookSecret: boolean };
    expect(member.handle).toBe("alfred");
    expect(member.hasWebhookSecret).toBe(true);
    expect(JSON.stringify(created.body)).not.toContain("never-return-this");

    const patched = await json(`/api/directory/${member.id}`, {
      method: "PATCH",
      body: JSON.stringify({ role: "Operator" }),
    });
    expect((patched.body.member as { role: string }).role).toBe("Operator");
    expect(JSON.stringify(patched.body)).not.toContain("never-return-this");
  });

  it("creates a record with caller, assigned_to, watch_list, and optional group", async () => {
    const directory = await json("/api/directory");
    const members = directory.body.members as { id: string; handle: string; kind: string }[];
    const owner = members.find((m) => m.kind === "user")!;
    const bot = members.find((m) => m.handle === "alfred")!;

    const created = await json("/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Direct assignment",
        body: "Please handle this",
        kind: "handoff",
        callerId: owner.id,
        assignedToId: bot.id,
        watchList: [owner.id],
        actor_id: owner.id,
      }),
    });
    expect(created.res.status).toBe(201);
    const note = created.body.note as {
      audience: string;
      callerId: string;
      assignedToId: string;
      watchList: string[];
    };
    expect(note.audience).toBe("");
    expect(note.callerId).toBe(owner.id);
    expect(note.assignedToId).toBe(bot.id);
    expect(note.watchList).toContain(owner.id);
  });

  it("pings a member webhook with Authorization Bearer and returns latency", async () => {
    const received: { auth?: string; body: Record<string, unknown> }[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
        });
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const created = await json("/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "Ping Target",
          handle: "ping-target",
          kind: "bot",
          webhookUrl: `http://127.0.0.1:${port}/hook`,
          webhookSecret: "api-ping-secret",
        }),
      });
      const id = (created.body.member as { id: string }).id;
      const ping = await json(`/api/directory/${id}/test-webhook`, { method: "POST", body: "{}" });
      expect(ping.res.status).toBe(200);
      expect(ping.body.ok).toBe(true);
      expect(typeof ping.body.latencyMs).toBe("number");
      expect(received[0]?.auth).toBe("Bearer api-ping-secret");
      expect(received[0]?.body.event).toBe("test");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
