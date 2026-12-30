import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";

type Captured = {
  headers: IncomingMessage["headers"];
  raw: string;
};

import { adminJson as json, signInUi } from "./admin";

test.describe("Board reliable queue UX", () => {
  test("replays after a receiver comes back and shows signing, labels, and LAN settings", async ({ page, baseURL }) => {
    const origin = baseURL!;
    const received: Captured[] = [];
    let online = true;
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        if (!online) {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        received.push({
          headers: req.headers,
          raw: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const created = await json(origin, "/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "Local Runtime",
          handle: "local-runtime",
          kind: "bot",
          webhookUrl: `http://127.0.0.1:${port}/agent`,
          webhookSecret: "local-bearer",
          webhookSigningSecret: "e2e-signing-secret",
          webhookLabels: ["for:local-agent"],
          upsert: true,
        }),
      });
      expect(created.res.ok).toBeTruthy();
      const memberId = (created.body.member as { id: string }).id;

      await json(origin, "/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ allowLanHttp: true }),
      });

      online = false;
      const note = await json(origin, "/api/board", {
        method: "POST",
        body: JSON.stringify({
          title: "Offline then replay",
          kind: "handoff",
          assigned_to_id: memberId,
          tags: ["for:local-agent"],
        }),
      });
      expect(note.res.ok).toBeTruthy();

      await expect.poll(async () => {
        const deliveries = await json(origin, `/api/webhooks/deliveries?target_id=${memberId}`);
        return (deliveries.body.deliveries as { status: string }[]).some((item) => item.status === "retrying" || item.status === "dead" || item.status === "pending");
      }).toBeTruthy();

      mkdirSync("/opt/cursor/artifacts", { recursive: true });
      await signInUi(page, origin);
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Delivery", exact: true }).waitFor();
      await page.locator(".delivery-table").screenshot({ path: "/opt/cursor/artifacts/delivery-log-retry-dead-light.png" });
      await page.evaluate(() => {
        localStorage.setItem("open-mcp-theme", "dark");
        document.documentElement.dataset.theme = "dark";
        document.documentElement.classList.add("dark");
      });
      await page.locator(".delivery-table").screenshot({ path: "/opt/cursor/artifacts/delivery-log-retry-dead-dark.png" });

      online = true;
      const listed = await json(origin, `/api/webhooks/deliveries?target_id=${memberId}`);
      const delivery = (listed.body.deliveries as { id: string; status: string }[])[0];
      if (delivery && delivery.status !== "delivered") {
        await json(origin, `/api/webhooks/deliveries/${delivery.id}/retry`, { method: "POST" });
      }

      await expect.poll(() => received.length).toBeGreaterThan(0);
      expect(received[0]?.headers["x-open-mcp-signature"]).toMatch(/^sha256=/);
      expect(received[0]?.headers["x-open-mcp-timestamp"]).toBeTruthy();
      expect(received[0]?.headers["x-open-mcp-delivery"]).toBeTruthy();

      async function applyTheme(theme: "light" | "dark") {
        await page.evaluate((next) => {
          localStorage.setItem("open-mcp-theme", next);
          document.documentElement.dataset.theme = next;
          document.documentElement.classList.toggle("dark", next === "dark");
        }, theme);
      }

      await applyTheme("light");
      await page.getByRole("button", { name: "Members" }).click();
      const localCard = page.locator(".member-card").filter({ hasText: "Local Runtime" });
      await localCard.click();
      await page.getByRole("heading", { name: "Webhook" }).scrollIntoViewIfNeeded();
      await page.locator(".card").filter({ has: page.getByRole("heading", { name: "Webhook" }) }).screenshot({
        path: "/opt/cursor/artifacts/target-settings-signing-labels-lan-light.png",
      });
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Network" }).scrollIntoViewIfNeeded();
      await page.locator(".card").filter({ has: page.getByRole("heading", { name: "Network" }) }).screenshot({
        path: "/opt/cursor/artifacts/lan-http-setting-light.png",
      });

      await applyTheme("dark");
      await page.getByRole("button", { name: "Members" }).click();
      await page.locator(".member-card").filter({ hasText: "Local Runtime" }).click();
      await page.getByRole("heading", { name: "Webhook" }).scrollIntoViewIfNeeded();
      await page.locator(".card").filter({ has: page.getByRole("heading", { name: "Webhook" }) }).screenshot({
        path: "/opt/cursor/artifacts/target-settings-signing-labels-lan-dark.png",
      });
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Network" }).scrollIntoViewIfNeeded();
      await page.locator(".card").filter({ has: page.getByRole("heading", { name: "Network" }) }).screenshot({
        path: "/opt/cursor/artifacts/lan-http-setting-dark.png",
      });

      await json(origin, "/api/settings", { method: "PATCH", body: JSON.stringify({ allowLanHttp: true, revokeGrandfatheredLanHttp: false }) });
      const lan = await json(origin, "/api/directory", {
        method: "POST",
        body: JSON.stringify({
          name: "Grandfathered Runtime",
          handle: "grandfathered-runtime",
          kind: "bot",
          webhookUrl: "http://192.168.10.20:8787/hook",
          upsert: true,
        }),
      });
      expect(lan.res.ok).toBeTruthy();
      await json(origin, "/api/settings", { method: "PATCH", body: JSON.stringify({ allowLanHttp: false }) });
      await json(origin, `/api/directory/${(lan.body.member as { id: string }).id}/test-webhook`, { method: "POST", body: "{}" });

      await applyTheme("light");
      await page.getByRole("button", { name: "Members" }).click();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Members" }).first()).toBeVisible();
      const grandfathered = page.locator(".member-card").filter({ hasText: "Grandfathered Runtime" });
      await expect(grandfathered).toBeVisible();
      await grandfathered.screenshot({
        path: "/opt/cursor/artifacts/grandfathered-badge-directory-light.png",
      });
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Delivery", exact: true }).scrollIntoViewIfNeeded();
      await page.locator(".delivery-table").screenshot({ path: "/opt/cursor/artifacts/grandfathered-badge-delivery-log-light.png" });
      await page.getByRole("heading", { name: "Network" }).scrollIntoViewIfNeeded();
      await expect(page.getByLabel("Allow LAN HTTP webhook targets")).not.toBeChecked();
      await page.locator(".card").filter({ has: page.getByRole("heading", { name: "Network" }) }).screenshot({
        path: "/opt/cursor/artifacts/revoke-grandfathered-setting-light.png",
      });

      await applyTheme("dark");
      await page.getByRole("button", { name: "Members" }).click();
      const grandfatheredDark = page.locator(".member-card").filter({ hasText: "Grandfathered Runtime" });
      await expect(grandfatheredDark).toBeVisible();
      await grandfatheredDark.screenshot({
        path: "/opt/cursor/artifacts/grandfathered-badge-directory-dark.png",
      });
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("heading", { name: "Delivery", exact: true }).scrollIntoViewIfNeeded();
      await page.locator(".delivery-table").screenshot({ path: "/opt/cursor/artifacts/grandfathered-badge-delivery-log-dark.png" });
      await page.getByRole("heading", { name: "Network" }).scrollIntoViewIfNeeded();
      await page.locator(".card").filter({ has: page.getByRole("heading", { name: "Network" }) }).screenshot({
        path: "/opt/cursor/artifacts/revoke-grandfathered-setting-dark.png",
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
