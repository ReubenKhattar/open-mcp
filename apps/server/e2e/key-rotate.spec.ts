import { expect, test } from "@playwright/test";
import { openArea, signInBoard } from "./helpers";

test("rotate shows the new key once and can revoke the old key", async ({ page, baseURL }, testInfo) => {
  await signInBoard(page, baseURL!);
  await openArea(page, "Connect");
  const label = `rotate-${testInfo.project.name}-${Date.now()}`;
  await page.locator("#key-label").fill(label);
  await page.getByRole("button", { name: /Create key|Generate Key/ }).click();
  await expect(page.getByText("This key is shown once. Store it in the client. Board cannot show it again.")).toBeVisible();
  const firstSecret = (await page.locator(".success-banner").filter({ hasText: "shown once" }).locator("pre").innerText()).trim();

  const row = page.locator("tr").filter({ hasText: label }).first();
  await row.getByRole("button", { name: "Rotate" }).click();
  await expect(page.locator("#rotate-old-key")).toBeVisible();
  await expect(page.getByText("This key is shown once. Store it in the client. Board cannot show it again.")).toBeVisible();
  const nextSecret = (await page.locator(".success-banner").filter({ hasText: "shown once" }).locator("pre").innerText()).trim();
  expect(nextSecret.startsWith("omcp_")).toBe(true);
  expect(nextSecret).not.toBe(firstSecret);
  await expect(page.getByText(/still active until revoked/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Revoke old key" })).toBeVisible();

  page.once("dialog", (dialog) => {
    expect(dialog.message()).toMatch(/Revoke old key/);
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Revoke old key" }).click();
  await expect(page.getByText(/Old key .* revoked/)).toBeVisible();
  await expect(page.locator("tr").filter({ hasText: label })).toHaveCount(2);
  await expect(page.locator("tr").filter({ hasText: label }).filter({ hasText: "revoked" })).toHaveCount(1);
  await expect(page.locator("tr").filter({ hasText: label }).filter({ hasText: "active" })).toHaveCount(1);
});
