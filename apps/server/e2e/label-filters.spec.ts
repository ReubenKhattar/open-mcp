import { expect, test } from "@playwright/test";

import { adminJson as json, signInUi } from "./admin";
import { screenshotPath } from "./helpers";

test("global hook form and include/exclude chips", async ({ page, baseURL }) => {
  const origin = baseURL!;
  await signInUi(page, origin);
  const hookName = `Filtered audit ${Date.now()}`;
  const created = await json(origin, "/api/hooks", {
    method: "POST",
    body: JSON.stringify({
      name: hookName,
      url: "http://127.0.0.1:9/audit",
      webhookLabels: ["for:alfred", "-watchdog"],
    }),
  });
  expect(created.res.ok).toBeTruthy();

  await page.goto(`${origin}/#/settings/hooks`);
  await expect(page.getByRole("heading", { name: "Global hooks" })).toBeVisible();
  await expect(page.getByText(hookName)).toBeVisible();
  await page.getByLabel("Label filters").fill("for:alfred, -watchdog");
  await expect(page.getByLabel("Label filters")).toHaveValue("for:alfred, -watchdog");

  async function applyTheme(theme: "light" | "dark") {
    await page.evaluate((next) => {
      localStorage.setItem("open-mcp-theme", next);
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
    }, theme);
  }

  await applyTheme("light");
  await page.locator(".firehose-panel").screenshot({ path: screenshotPath("global-hook-filters-light.png") });
  await applyTheme("dark");
  await page.locator(".firehose-panel").screenshot({ path: screenshotPath("global-hook-filters-dark.png") });
});
