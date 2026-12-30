import { expect, test } from "@playwright/test";
import { E2E_ADMIN_PASSWORD, signInUi } from "./admin";
import { isPhoneProject, openArea } from "./helpers";

test("ending a session sends the other tab to login, and Sign out ends one device", async ({ browser, baseURL }, testInfo) => {
  const origin = baseURL!;
  const shared = await browser.newContext();
  const page = await shared.newPage();
  const other = await shared.newPage();
  try {
    await signInUi(page, origin);
    await other.goto(origin);
    await expect(page.locator(".app-frame")).toBeVisible();
    await expect(other.locator(".app-frame")).toBeVisible();

    await page.request.post(`${origin}/api/auth/logout`, { headers: { origin } });
    await other.bringToFront();
    await other.reload();
    await expect(other.getByRole("heading", { name: /Sign In/ })).toBeVisible();

    await signInUi(page, origin);
    if (isPhoneProject(testInfo)) {
      await page.locator(".bottom-tab-bar").getByRole("button", { name: "Settings" }).tap();
    } else {
      await openArea(page, "Settings");
    }
    await page.goto(`${origin}/#/settings/security`);
    const current = page.locator("#settings-security li").filter({ hasText: "this device" });
    await expect(current).toBeVisible();
    await current.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: /Sign In/ })).toBeVisible();
  } finally {
    await shared.close();
  }
  expect(E2E_ADMIN_PASSWORD.length).toBeGreaterThan(0);
});
