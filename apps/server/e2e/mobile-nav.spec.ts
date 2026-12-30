import { expect, test } from "@playwright/test";
import { allocatePort, finishFreshFirstRun, signInBoard, startServer } from "./helpers";

test("phone bottom bar opens Work, Members, Connect, and Settings", async ({ page, baseURL }) => {
  await signInBoard(page, baseURL!);
  await expect(page.locator(".bottom-tab-bar")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open navigation" })).toHaveCount(0);

  for (const label of ["Work", "Members", "Connect", "Settings"] as const) {
    const tab = page.locator(".bottom-tab-bar").getByRole("button", { name: label });
    await expect(tab).toBeVisible();
    const box = await tab.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await tab.tap();
    await expect(page.getByRole("heading", { name: label, exact: true }).first()).toBeVisible();
  }
});

test("phone bottom bar stays usable with the insecure banner", async ({ page }) => {
  const port = await allocatePort();
  const server = await startServer(port, { OPEN_MCP_INSECURE_OPEN_ADMIN: "1", ADMIN_PASSWORD: "" });
  try {
    await page.goto(`http://127.0.0.1:${port}/#/work`);
    await expect(page.locator(".insecure-admin-banner")).toBeVisible();
    await finishFreshFirstRun(page);
    await expect(page.locator(".bottom-tab-bar")).toBeVisible();
    await page.locator(".bottom-tab-bar").getByRole("button", { name: "Connect" }).tap();
    await expect(page.getByRole("heading", { name: "Connect" }).first()).toBeVisible();
    await page.locator(".bottom-tab-bar").getByRole("button", { name: "Settings" }).tap();
    await expect(page.getByRole("heading", { name: "Settings" }).first()).toBeVisible();
  } finally {
    server.kill("SIGTERM");
  }
});
