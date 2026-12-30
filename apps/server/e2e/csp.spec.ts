import { expect, test, type Page } from "@playwright/test";
import { isPhoneProject, openArea, signInBoard } from "./helpers";

async function collectCsp(page: Page) {
  const violations: string[] = [];
  page.on("console", (msg) => {
    if (/content security policy|csp/i.test(msg.text())) violations.push(msg.text());
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __csp?: string[] }).__csp = [
        ...((window as unknown as { __csp?: string[] }).__csp ?? []),
        `${event.violatedDirective} ${event.blockedURI}`,
      ];
    });
  });
  return violations;
}

async function assertNoCsp(page: Page, violations: string[], screen: string) {
  const collected = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
  expect(collected, `${screen}: ${collected.join("\n")}`).toEqual([]);
  expect(violations, `${screen}: ${violations.join("\n")}`).toEqual([]);
}

test("Board and PWA load with no CSP violations", async ({ page, baseURL }, testInfo) => {
  const origin = baseURL!;
  const violations = await collectCsp(page);

  const health = await page.request.get(`${origin}/api/health`);
  expect(health.headers()["content-security-policy"] ?? "").toContain("default-src 'self'");
  expect(health.headers()["content-security-policy"] ?? "").toContain("style-src 'self'");

  await page.goto(origin);
  await expect(page.getByRole("heading", { name: /Sign In/ })).toBeVisible();
  await assertNoCsp(page, violations, "login");

  await signInBoard(page, origin);
  await expect(page.locator(".app-frame")).toBeVisible();

  for (const area of ["Work", "Members", "Connect", "Settings"] as const) {
    await openArea(page, area);
    await expect(page.getByRole("heading", { name: area }).first()).toBeVisible();
    await assertNoCsp(page, violations, area);
  }

  await page.goto(`${origin}/#/settings/backups`);
  await expect(page.getByRole("heading", { name: "Backups" })).toBeVisible();
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByRole("button", { name: "Restore" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).first().click();
  await expect(page.getByRole("heading", { name: "Restore preview" })).toBeVisible();
  await assertNoCsp(page, violations, "Backups");

  if (isPhoneProject(testInfo)) {
    await expect(page.locator(".bottom-tab-bar")).toBeVisible();
  }

  const sw = await page.request.get(`${origin}/sw.js`);
  expect(sw.ok()).toBeTruthy();
  const manifest = await page.request.get(`${origin}/manifest.webmanifest`);
  expect(manifest.ok()).toBeTruthy();
});
