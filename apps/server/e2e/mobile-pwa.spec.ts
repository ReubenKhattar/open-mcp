import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { adminJson as json, signInUi } from "./admin";

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function assertHit(page: Page, locator: ReturnType<Page["locator"]>) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).toBeTruthy();
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return Boolean(el?.closest("button, a, input, select"));
  }, { x: box!.x + box!.width / 2, y: box!.y + Math.min(box!.height / 2, 20) });
  expect(hit).toBe(true);
}

async function applyTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    localStorage.setItem("open-mcp-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }, theme);
}

test("phone layout, cards, sheets, and installability", async ({ page, baseURL }, testInfo) => {
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  const origin = baseURL!;
  const tag = testInfo.project.name;
  await signInUi(page, origin);
  await json(origin, "/api/board", {
    method: "POST",
    body: JSON.stringify({ title: `Phone card ${tag}`, body: "Open me", kind: "task" }),
  });

  await expect(page.locator(".bottom-nav")).toBeVisible();
  await assertNoHorizontalOverflow(page);

  const fontSize = await page.locator("input, select, textarea").first().evaluate((el) => getComputedStyle(el).fontSize);
  expect(Number.parseFloat(fontSize)).toBeGreaterThanOrEqual(16);

  await assertHit(page, page.locator(".bottom-nav").getByRole("button", { name: "Board" }));
  await page.locator(".bottom-nav").getByRole("button", { name: "Assigned to Me" }).tap();
  await expect(page.getByRole("heading", { name: "Assigned to Me" })).toBeVisible();
  await page.locator(".bottom-nav").getByRole("button", { name: "Directory" }).tap();
  await expect(page.getByRole("heading", { name: "Directory" })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await page.locator(".bottom-nav").getByRole("button", { name: "Groups & Projects" }).tap();
  await expect(page.getByRole("heading", { name: "Groups & Projects" })).toBeVisible();
  await page.locator(".bottom-nav").getByRole("button", { name: "More" }).tap();
  await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
  await page.locator(".more-sheet").getByRole("button", { name: "API Keys & Connect" }).tap();
  await expect(page.getByRole("heading", { name: "API Keys & Connect" })).toBeVisible();
  await expect(page.locator(".phone-card-list")).toBeVisible();
  await assertNoHorizontalOverflow(page);

  await page.locator(".bottom-nav").getByRole("button", { name: "Board" }).tap();
  await expect(page.locator(".record-card").filter({ hasText: `Phone card ${tag}` })).toBeVisible();
  await page.locator(".record-card").filter({ hasText: `Phone card ${tag}` }).tap();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".record-drawer")).toBeVisible();

  for (const theme of ["light", "dark"] as const) {
    await applyTheme(page, theme);
    await page.screenshot({ path: `/opt/cursor/artifacts/mobile-${tag}-record-${theme}.png` });
    await page.getByRole("button", { name: "Close record" }).click();
    await page.screenshot({ path: `/opt/cursor/artifacts/mobile-${tag}-board-${theme}.png` });
    await page.locator(".bottom-nav").getByRole("button", { name: "Directory" }).tap();
    await page.screenshot({ path: `/opt/cursor/artifacts/mobile-${tag}-directory-${theme}.png` });
    await page.locator(".bottom-nav").getByRole("button", { name: "More" }).tap();
    await page.screenshot({ path: `/opt/cursor/artifacts/mobile-${tag}-more-${theme}.png` });
    await page.locator(".more-sheet").getByRole("button", { name: "API Keys & Connect" }).tap();
    await page.screenshot({ path: `/opt/cursor/artifacts/mobile-${tag}-keys-${theme}.png` });
    await page.locator(".bottom-nav").getByRole("button", { name: "Board" }).tap();
    await page.locator(".record-card").filter({ hasText: `Phone card ${tag}` }).tap();
  }

  await page.getByRole("button", { name: "Close record" }).click();
  await page.locator(".fab-new").tap();
  await expect(page.getByRole("dialog", { name: "New Record" })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();

  const manifest = await page.request.get(`${origin}/manifest.webmanifest`);
  expect(manifest.ok()).toBe(true);
  const body = await manifest.json() as { display: string; start_url: string; scope: string };
  expect(body.display).toBe("standalone");
  expect(body.start_url).toBe("./");
  expect(body.scope).toBe("./");

  const sw = await page.request.get(`${origin}/sw.js`);
  expect(sw.ok()).toBe(true);
  expect(await sw.text()).toContain("shouldBypassCache");
});
