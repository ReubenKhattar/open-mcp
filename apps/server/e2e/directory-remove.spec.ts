import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { adminJson as json, signInUi } from "./admin";

async function openDirectory(page: Page) {
  const tab = page.getByRole("button", { name: "Members" });
  if (await tab.isVisible()) {
    await tab.click();
  } else {
    await page.getByRole("button", { name: "Members" }).click();
  }
  await expect(page.getByRole("heading", { name: "Members" }).first()).toBeVisible();
}

async function applyTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    localStorage.setItem("open-mcp-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }, theme);
}

test("create a Directory member then Remove it through the confirm dialog", async ({ page, baseURL }, testInfo) => {
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  const origin = baseURL!;
  await signInUi(page, origin);
  const handle = `remove-${testInfo.project.name}-${Date.now()}`;
  const created = await json(origin, "/api/directory", {
    method: "POST",
    body: JSON.stringify({
      name: `Temp ${handle}`,
      handle,
      kind: "bot",
      role: "Disposable",
    }),
  });
  expect(created.res.status).toBe(201);

  await openDirectory(page);
  const card = page.locator(".member-card").filter({ hasText: `Temp ${handle}` });
  await expect(card).toBeVisible();
  if (testInfo.project.name === "desktop") {
    await card.click();
  }
  const remove = testInfo.project.name === "desktop"
    ? page.getByRole("button", { name: "Remove" }).first()
    : card.getByRole("button", { name: "Remove" });
  await expect(remove).toBeVisible();
  if (testInfo.project.name !== "desktop") await remove.tap();
  else await remove.click();

  const dialog = testInfo.project.name === "desktop"
    ? page.locator(".member-detail")
    : page.getByRole("dialog", { name: `Remove Temp ${handle}` });
  await expect(dialog.getByText(/bound API keys? will be revoked/)).toBeVisible();

  if (testInfo.project.name === "desktop") {
    await applyTheme(page, "light");
    await page.screenshot({ path: "/opt/cursor/artifacts/directory-remove-desktop-light.png" });
    await applyTheme(page, "dark");
    await page.screenshot({ path: "/opt/cursor/artifacts/directory-remove-desktop-dark.png" });
    await applyTheme(page, "light");
  } else {
    await applyTheme(page, "light");
    await page.screenshot({ path: "/opt/cursor/artifacts/directory-remove-phone-light.png" });
    await applyTheme(page, "dark");
    await page.screenshot({ path: "/opt/cursor/artifacts/directory-remove-phone-dark.png" });
  }

  const confirm = testInfo.project.name === "desktop"
    ? page.getByRole("button", { name: "Confirm remove" })
    : dialog.getByRole("button", { name: `Remove Temp ${handle}` });
  if (testInfo.project.name !== "desktop") await confirm.tap();
  else await confirm.click();
  await expect(page.locator(".member-card").filter({ hasText: `Temp ${handle}` })).toHaveCount(0);
  const listed = await json(origin, "/api/directory");
  const members = listed.body.members as { handle: string }[];
  expect(members.some((member) => member.handle === handle)).toBe(false);
});
