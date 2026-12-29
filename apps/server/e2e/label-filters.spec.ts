import { expect, test } from "@playwright/test";

async function json(baseURL: string, path: string, init?: RequestInit) {
  const res = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  return { res, body: await res.json() };
}

test("global hook form and include/exclude chips", async ({ page, baseURL }) => {
  const origin = baseURL!;
  const created = await json(origin, "/api/hooks", {
    method: "POST",
    body: JSON.stringify({
      name: "Filtered audit",
      url: "http://127.0.0.1:9/audit",
      webhookLabels: ["for:alfred", "-watchdog"],
    }),
  });
  expect(created.res.ok).toBeTruthy();

  await page.goto(`${origin}/#directory`);
  const firehose = page.locator(".firehose-panel");
  if (!(await firehose.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await page.getByText("Optional global firehose webhook").click();
  }
  await page.getByLabel("Label filters").fill("for:alfred, -watchdog");
  await expect(page.getByText("Prefix with")).toBeVisible();
  await expect(page.locator(".firehose-panel .pill.accent", { hasText: "for:alfred" })).toBeVisible();
  await expect(page.locator(".firehose-panel .pill.danger", { hasText: "-watchdog" })).toBeVisible();

  async function applyTheme(theme: "light" | "dark") {
    await page.evaluate((next) => {
      localStorage.setItem("open-mcp-theme", next);
      document.documentElement.dataset.theme = next;
      document.documentElement.classList.toggle("dark", next === "dark");
    }, theme);
  }

  await applyTheme("light");
  await page.locator(".firehose-panel").screenshot({ path: "/opt/cursor/artifacts/global-hook-filters-light.png" });
  await applyTheme("dark");
  await page.locator(".firehose-panel").screenshot({ path: "/opt/cursor/artifacts/global-hook-filters-dark.png" });
});
