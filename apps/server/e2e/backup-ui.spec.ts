import { expect, test } from "@playwright/test";
import { signInUi } from "./admin";

test("Setup backups can create a backup and preview restore", async ({ page, baseURL }) => {
  await signInUi(page, baseURL!);
  await page.getByRole("button", { name: "Setup" }).click();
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
