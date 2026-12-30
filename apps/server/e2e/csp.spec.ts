import { expect, test } from "@playwright/test";
import { signInBoard } from "./helpers";

test("Board and PWA load with no CSP violations", async ({ page, baseURL }) => {
  const origin = baseURL!;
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

  const health = await page.request.get(`${origin}/api/health`);
  expect(health.headers()["content-security-policy"] ?? "").toContain("default-src 'self'");

  await signInBoard(page, origin);
  await expect(page.locator(".app-frame")).toBeVisible();
  const collected = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
  expect(collected, collected.join("\n")).toEqual([]);
  expect(violations, violations.join("\n")).toEqual([]);

  const sw = await page.request.get(`${origin}/sw.js`);
  expect(sw.ok()).toBeTruthy();
  const manifest = await page.request.get(`${origin}/manifest.webmanifest`);
  expect(manifest.ok()).toBeTruthy();
});
