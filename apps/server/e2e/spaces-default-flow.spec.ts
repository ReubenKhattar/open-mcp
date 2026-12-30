import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { expect, test } from "@playwright/test";
import { adminJson as json, signInUi } from "./admin";

test.describe("default Space Board flow", () => {
  test("create, edit, comment, link, claim, overdue sweep, and webhook delivery stay in the default Space", async ({
    page,
    baseURL,
  }) => {
    const origin = baseURL!;
    const received: Record<string, unknown>[] = [];
    const hookServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", () => resolve()));
    const address = hookServer.address();
    const hookPort = typeof address === "object" && address ? address.port : 0;
    const stamp = Date.now();

    try {
      await signInUi(page, origin);

      const bot = await json(origin, "/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "Flow Bot",
          handle: `flow-bot-${stamp}`,
          kind: "bot",
          webhookUrl: `http://127.0.0.1:${hookPort}/flow`,
          webhookSecret: "e2e-flow-secret",
        }),
      });
      expect(bot.res.status).toBe(201);
      const botId = (bot.body.member as { id: string }).id;

      const created = await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: `Default flow ${stamp}`,
          body: "created in default Space",
          kind: "task",
          assignedToId: botId,
          dueAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      });
      expect(created.res.status).toBe(201);
      const noteId = (created.body.note as { id: string }).id;

      const related = await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: `Default flow related ${stamp}`,
          body: "link target",
          kind: "task",
        }),
      });
      expect(related.res.status).toBe(201);
      const relatedId = (related.body.note as { id: string }).id;

      const edited = await json(origin, `/api/board/${noteId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: `Default flow edited ${stamp}`, body: "edited in default Space" }),
      });
      expect(edited.res.status).toBe(200);

      const commented = await json(origin, `/api/board/${noteId}/comment`, {
        method: "POST",
        body: JSON.stringify({ comment: "Default Space comment" }),
      });
      expect(commented.res.status).toBe(200);

      const linked = await json(origin, `/api/board/${noteId}/links`, {
        method: "POST",
        body: JSON.stringify({ to_id: relatedId, kind: "related_to" }),
      });
      expect(linked.res.status).toBe(201);

      const claimed = await json(origin, `/api/board/${noteId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "claimed", claimedBy: "roob" }),
      });
      expect(claimed.res.status).toBe(200);
      expect((claimed.body.note as { status: string }).status).toBe("claimed");

      const swept = await json(origin, "/api/board/sweep-overdue", { method: "POST", body: "{}" });
      expect(swept.res.status).toBe(200);
      expect((swept.body.recordIds as string[]) ?? []).toContain(noteId);

      await expect.poll(async () => received.some((body) => body.record_id === noteId || body.recordId === noteId || JSON.stringify(body).includes(noteId))).toBe(true);

      await page.goto("/#board");
      await expect(page.getByText(`Default flow edited ${stamp}`)).toBeVisible();
      await page.getByText(`Default flow edited ${stamp}`).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByRole("dialog").getByRole("paragraph").filter({ hasText: "Default Space comment" })).toBeVisible();
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
    }
  });
});
