import { expect, test } from "@playwright/test";
import { isPhoneProject, startServer } from "./helpers";

test("Space reset stays disabled until the Space name is typed", async ({ page }, testInfo) => {
  const port = isPhoneProject(testInfo) ? (testInfo.project.name === "iphone-se" ? 3491 : 3492) : 3493;
  const password = "reset-admin-password";
  const server = await startServer(port, { ADMIN_PASSWORD: password, OPEN_MCP_INSECURE_OPEN_ADMIN: "" });
  const origin = `http://127.0.0.1:${port}`;
  try {
    await page.goto(origin);
    await page.getByLabel("Admin Password").fill(password);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.locator(".app-frame").waitFor();
    if (await page.getByRole("heading", { name: "First run" }).isVisible().catch(() => false)) {
      await page.getByRole("button", { name: "Skip" }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    }
    const created = await page.request.post(`${origin}/api/board`, {
      headers: { origin, "x-open-mcp-space": "spc_default" },
      data: { title: "Reset target", kind: "task", body: "Remove me" },
    });
    expect(created.ok()).toBeTruthy();

    await page.goto(`${origin}/#/settings/danger`);
    await expect(page.locator("#settings-danger")).toBeVisible();
    const reset = page.locator("#settings-danger").getByRole("button", { name: "Reset" });
    await expect(reset).toBeDisabled();
    await page.locator("#reset-confirm").fill("nope");
    await expect(reset).toBeDisabled();
    await page.locator("#reset-confirm").fill("Default");
    await expect(reset).toBeEnabled();
    await reset.click();
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    await expect(page.getByText("Reset target")).toHaveCount(0);
  } finally {
    server.kill("SIGTERM");
  }
});
