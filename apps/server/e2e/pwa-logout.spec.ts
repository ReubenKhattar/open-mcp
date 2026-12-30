import { expect, test } from "@playwright/test";
import { adminJson as json } from "./admin";
import { isPhoneProject, signInBoard } from "./helpers";

test("logout clears in-memory Board state, drafts for the session, and live updates", async ({ page, baseURL }, testInfo) => {
  const origin = baseURL!;
  const title = `Logout secret ${testInfo.project.name} ${Date.now()}`;
  await json(origin, "/api/board", {
    method: "POST",
    body: JSON.stringify({ title, kind: "task", body: "Should disappear after logout" }),
  });

  await signInBoard(page, origin);
  await expect(page.getByText(title)).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem("open-mcp-draft:spc_default:logout-draft", "unsaved draft");
    (window as unknown as { __openMcpFetches?: string[] }).__openMcpFetches = [];
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const input = args[0];
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      (window as unknown as { __openMcpFetches: string[] }).__openMcpFetches.push(url);
      return original(...args);
    };
  });

  if (isPhoneProject(testInfo)) {
    await page.locator(".bottom-tab-bar").getByRole("button", { name: "Settings" }).tap();
  }
  await page.getByRole("button", { name: /Sign Out|Sign out/ }).first().click();
  await expect(page.getByRole("heading", { name: /Sign In/ })).toBeVisible();
  await expect(page.getByText(title)).toHaveCount(0);

  const leftover = await page.evaluate(() => ({
    draft: localStorage.getItem("open-mcp-draft:spc_default:logout-draft"),
    caches: "caches" in window ? undefined : [],
  }));
  expect(leftover.draft).toBeNull();

  if ("serviceWorker" in globalThis) {
    const registrations = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return [];
      const regs = await navigator.serviceWorker.getRegistrations();
      return Promise.all(regs.map(async (reg) => {
        const sub = await reg.pushManager.getSubscription();
        return { scope: reg.scope, subscribed: Boolean(sub) };
      }));
    });
    expect(registrations.every((item) => !item.subscribed)).toBe(true);
  }

  await page.waitForTimeout(500);
  const eventFetches = await page.evaluate(() => {
    const urls = (window as unknown as { __openMcpFetches?: string[] }).__openMcpFetches ?? [];
    return urls.filter((url) => url.includes("/api/events")).length;
  });
  expect(eventFetches).toBe(0);

  const manifest = await page.request.get(`${origin}/manifest.webmanifest`);
  expect(manifest.status()).toBe(200);
  const body = await manifest.json() as { start_url?: string; scope?: string };
  expect(body.start_url === "./" || body.start_url === "." || body.start_url === "/").toBeTruthy();
  expect(body.scope === "./" || body.scope === "." || body.scope === "/").toBeTruthy();
  const worker = await page.request.get(`${origin}/sw.js`);
  expect(worker.status()).toBe(200);
});
