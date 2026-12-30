import { expect, test } from "@playwright/test";
import { signInUi } from "./admin";

test("Setup backups can create a backup and preview restore", async ({ page, baseURL }) => {
  await signInUi(page, baseURL!);
  await page.goto(`${baseURL}/#/settings/backups`);
  await expect(page.getByRole("heading", { name: "Backups" })).toBeVisible();
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByText("Backup created.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "manual" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).first().click();
  await expect(page.getByRole("heading", { name: "Restore preview" })).toBeVisible();
  await expect(page.getByText(/Path:/)).toBeVisible();
  await expect(page.getByText(/Held deliveries:/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save schedule" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Restore preview" })).toHaveCount(0);
});

test("Backup retention stays a draft until Save and confirms a reduction", async ({ page, baseURL }) => {
  await signInUi(page, baseURL!);
  await page.goto(`${baseURL}/#/settings/backups`);
  await expect(page.getByRole("heading", { name: "Backups" })).toBeVisible();
  const scheduled = page.getByLabel("Keep scheduled");
  await expect(scheduled).toHaveValue("14");
  await scheduled.fill("3");
  await page.reload();
  if (await page.getByRole("button", { name: "Sign In" }).count()) {
    await signInUi(page, baseURL!);
  }
  await page.goto(`${baseURL}/#/settings/backups`);
  await expect(page.getByLabel("Keep scheduled")).toHaveValue("14");

  await page.getByLabel("Keep scheduled").fill("2");
  const dismissed = page.waitForEvent("dialog").then((dialog) => {
    expect(dialog.message()).toMatch(/Reduce backup retention/);
    return dialog.dismiss();
  });
  await page.getByRole("button", { name: "Save schedule" }).click();
  await dismissed;
  await expect(page.getByLabel("Keep scheduled")).toHaveValue("2");

  const accepted = page.waitForEvent("dialog").then((dialog) => {
    expect(dialog.message()).toMatch(/Reduce backup retention/);
    return dialog.accept();
  });
  await page.getByRole("button", { name: "Save schedule" }).click();
  await accepted;
  await expect(page.getByText("Backup schedule saved.")).toBeVisible();
  await expect(page.getByLabel("Keep scheduled")).toHaveValue("2");
});
