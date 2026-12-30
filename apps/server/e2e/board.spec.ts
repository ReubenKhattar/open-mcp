import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { expect, test } from "@playwright/test";

import { adminJson as json, signInUi } from "./admin";

test.describe("Board Directory workflow", () => {
  test("Directory CRUD, ping, board views, and ownership slices", async ({ page, baseURL }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const received: { auth?: string; body: Record<string, unknown> }[] = [];
    const hookServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", () => resolve()));
    const address = hookServer.address();
    const hookPort = typeof address === "object" && address ? address.port : 0;

    try {
      const origin = baseURL!;
      await signInUi(page, origin);
      const directory = await json(origin, "/api/directory");
      const owner = (directory.body.members as { id: string; handle: string; kind: string }[]).find((m) => m.handle === "roob");
      expect(owner).toBeTruthy();

      const bot = await json(origin, "/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "Alfred",
          handle: "alfred",
          kind: "bot",
          role: "Chief of Staff",
          webhookUrl: `http://127.0.0.1:${hookPort}/alfred`,
          webhookSecret: "e2e-alfred-secret",
        }),
      });
      expect(bot.res.status).toBe(201);
      expect(JSON.stringify(bot.body)).not.toContain("e2e-alfred-secret");

      const casey = await json(origin, "/api/directory", {
        method: "POST",
        body: JSON.stringify({ name: "Casey", handle: "casey", kind: "user", role: "Software Engineer" }),
      });

      await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: "Review webhook routing",
          body: "Confirm Caller and Assigned To on the Board.",
          kind: "handoff",
          callerId: owner!.id,
          assignedToId: (bot.body.member as { id: string }).id,
          watchList: [(casey.body.member as { id: string }).id],
          actor_id: owner!.id,
        }),
      });
      await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: "Owner follow-up",
          body: "Opened by Roob and assigned to Roob.",
          kind: "task",
          callerId: owner!.id,
          assignedToId: owner!.id,
          actor_id: owner!.id,
        }),
      });
      await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: "Needs an owner",
          body: "Unassigned sample record.",
          kind: "task",
          callerId: owner!.id,
          actor_id: owner!.id,
        }),
      });

      await page.goto("/#directory");
      await expect(page.getByRole("heading", { name: "Directory" })).toBeVisible();
      await expect(page.locator(".member-card").filter({ hasText: "Alfred" })).toBeVisible();
      await page.locator(".member-card").filter({ hasText: "Alfred" }).getByRole("button", { name: "Test Ping" }).click();
      await expect(page.getByText(/HTTP 200/)).toBeVisible({ timeout: 10000 });
      expect(received.some((item) => item.auth === "Bearer e2e-alfred-secret" && item.body.event === "test")).toBe(true);

      await page.locator("#directory-name").fill("Builder");
      await expect(page.locator("#directory-handle")).toHaveValue("builder");
      await page.locator("#directory-role").fill("Software Engineer");
      await page.getByRole("button", { name: "Onboard member" }).click();
      await expect(page.getByRole("strong").filter({ hasText: "Builder" })).toBeVisible();

      await page.goto("/#board");
      await expect(page.getByRole("heading", { name: "Board" })).toBeVisible();
      await expect(page.getByText("Review webhook routing")).toBeVisible();
      await expect(page.getByRole("button", { name: "Alfred" }).first()).toBeVisible();

      await page.getByRole("button", { name: "Kanban" }).click();
      await expect(page.getByText("Review webhook routing")).toBeVisible();
      await page.getByRole("button", { name: "List" }).click();

      await page.getByText("Review webhook routing").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByText("Watch List")).toBeVisible();
      await expect(page.getByLabel("Assigned To")).toBeVisible();
      await page.getByRole("button", { name: "Close record" }).click();

      await page.getByRole("button", { name: "Assigned to Me" }).click();
      await expect(page.getByRole("heading", { name: "Assigned to Me" })).toBeVisible();
      await expect(page.getByText("Owner follow-up")).toBeVisible();

      await page.getByRole("button", { name: "Opened by Me" }).click();
      await expect(page.getByRole("heading", { name: "Opened by Me" })).toBeVisible();
      await expect(page.getByText("Review webhook routing")).toBeVisible();

      await page.getByRole("button", { name: "Unassigned" }).click();
      await expect(page.getByRole("heading", { name: "Unassigned" })).toBeVisible();
      await expect(page.getByText("Needs an owner")).toBeVisible();

      await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: /^Board/ }).click();
      await page.getByRole("button", { name: "New Record" }).click();
      await expect(page.getByRole("heading", { name: "New Record" })).toBeVisible();
      await page.locator("#new-record-title-input").fill("Created from UI");
      await page.locator("#new-record-assigned").selectOption({ label: "Alfred (@alfred) · bot" });
      await page.getByRole("button", { name: "Create Record" }).click();
      await expect(page.getByText("Created from UI")).toBeVisible();

      await page.getByRole("button", { name: "Groups & Projects" }).click();
      await expect(page.getByRole("heading", { name: "Groups & Projects" })).toBeVisible();
      await page.getByLabel("Group Name").fill("Platform");
      await page.getByRole("button", { name: "Add Group" }).click();
      await expect(page.getByRole("strong").filter({ hasText: "Platform" })).toBeVisible();
      await page.getByLabel("Add member to Platform").selectOption({ label: "Alfred (@alfred)" });
      await page.locator(".group-card").filter({ hasText: "Platform" }).getByRole("button", { name: "Add" }).click();
      await expect(page.locator(".group-card").filter({ hasText: "Platform" }).getByText("Alfred")).toBeVisible();
      await page.getByLabel("Add member to Platform").selectOption({ label: "Roob (@roob)" });
      await page.locator(".group-card").filter({ hasText: "Platform" }).getByRole("button", { name: "Add" }).click();
      await expect(page.locator(".group-card").filter({ hasText: "Platform" }).getByText("Roob")).toBeVisible();

      await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: "Group queue item",
          body: "Assigned to Platform",
          kind: "handoff",
          audience: "Platform",
          assignedToId: (bot.body.member as { id: string }).id,
          actor_id: owner!.id,
        }),
      });
      await page.goto("/#mygroups");
      await page.reload();
      await expect(page.getByRole("heading", { name: "My Groups' Work" })).toBeVisible();
      await expect(page.getByText("Group queue item")).toBeVisible();

      await page.getByRole("button", { name: "Groups & Projects" }).click();
      await page.getByLabel("Project Name").fill("Launch");
      await page.getByRole("button", { name: "Create Project" }).click();
      await expect(page.getByRole("strong").filter({ hasText: "Launch" })).toBeVisible();
      await page.getByRole("row").filter({ hasText: "Launch" }).getByRole("button", { name: "Edit" }).click();
      await page.getByLabel("Project description").fill("Edited from UI");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Edited from UI")).toBeVisible();

      await page.goto("/#board");
      await page.getByText("Review webhook routing").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByText("Activity Timeline")).toBeVisible();
      await page.getByPlaceholder("Add a work note. Caller and Watch List are notified unless you are the actor.").fill("Timeline work note from UI");
      await page.getByRole("button", { name: "Add comment" }).click();
      await expect(page.getByText("Timeline work note from UI")).toBeVisible();
      await page.getByRole("button", { name: "Close record" }).click();

      const failing = await json(origin, "/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "Failing Bot",
          handle: "failing-bot",
          kind: "bot",
          webhookUrl: "http://127.0.0.1:9/fail",
          webhookSecret: "fail-secret",
        }),
      });
      await json(origin, `/api/directory/${(failing.body.member as { id: string }).id}/test-webhook`, {
        method: "POST",
        body: "{}",
      });
      await page.goto("/#directory");
      await expect(page.getByRole("heading", { name: "Webhook Delivery Log" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Replay" }).first()).toBeVisible({ timeout: 10000 });
      await expect(page.locator(".data-table").filter({ hasText: "Attempts" })).toBeVisible();

      await page.goto("/#keys");
      await expect(page.getByRole("heading", { name: "API Keys & Connect" })).toBeVisible();
      await page.getByLabel("Key Label").fill("alfred-ui");
      await page.locator("#key-member").selectOption({ label: "Alfred (@alfred)" });
      await page.getByRole("button", { name: "Generate Key" }).click();
      await expect(page.getByRole("strong").filter({ hasText: "alfred-ui" })).toBeVisible();
      await expect(page.getByLabel("Bind alfred-ui to Directory member")).toBeVisible();

      expect(errors, errors.join("\n")).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
    }
  });

  test("edits and saves a record title and body", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);
    const created = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "Editable record",
        body: "Original body",
        kind: "note",
      }),
    });
    expect(created.res.ok).toBeTruthy();
    await page.goto("/#board");
    await page.getByText("Editable record").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByRole("dialog").locator("input").first().fill("Edited title");
    await page.getByRole("dialog").locator("textarea").first().fill("Edited body");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: "Edited title" })).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("paragraph").filter({ hasText: "Edited body" })).toBeVisible();
  });
});
