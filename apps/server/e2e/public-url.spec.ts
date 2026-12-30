import { expect, test } from "@playwright/test";
import { isPhoneProject, startServer } from "./helpers";

test("settings warns until a host is registered and confirms a Public URL change", async ({ page }, testInfo) => {
  const port = isPhoneProject(testInfo) ? (testInfo.project.name === "iphone-se" ? 3481 : 3482) : 3483;
  const password = "public-url-admin-password";
  const dataDir = `/tmp/open-mcp-e2e-public-url-${port}`;
  const first = await startServer(port, { ADMIN_PASSWORD: password, OPEN_MCP_INSECURE_OPEN_ADMIN: "", PGLITE_DATA_DIR: dataDir });
  first.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 400));
  const { createRequire } = await import("node:module");
  const require = createRequire(new URL("../../../packages/mcp-core/package.json", import.meta.url));
  const { PGlite } = require("@electric-sql/pglite") as { PGlite: new (path: string) => { query: (sql: string) => Promise<unknown>; close: () => Promise<void> } };
  const db = new PGlite(dataDir);
  await db.query("delete from board_settings where key in ('install_kind', 'first_run')");
  await db.close();
  const server = await startServer(port, { ADMIN_PASSWORD: password, OPEN_MCP_INSECURE_OPEN_ADMIN: "", PGLITE_DATA_DIR: dataDir, OPEN_MCP_E2E_KEEP_DATA: "1" });
  const origin = `http://127.0.0.1:${port}`;
  try {
    await page.goto(origin);
    await page.getByLabel("Admin Password").fill(password);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.locator(".app-frame").waitFor();
    await page.goto(`${origin}/#/settings/public-url`);
    await expect(page.getByRole("heading", { name: "Public URL" })).toBeVisible();
    await expect(page.locator("#settings-public-url").getByRole("alert")).toBeVisible();

    await page.getByLabel("Host to register").fill("board.tailnet.ts.net");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Register host" }).click();
    await expect(page.locator("#settings-public-url").getByText("board.tailnet.ts.net")).toBeVisible();
    await expect(page.locator("#settings-public-url").getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: /Register the tailnet/ })).toHaveCount(0);

    await page.locator("#public-url").fill("https://board.tailnet.ts.net");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.locator("#settings-public-url").getByRole("button", { name: "Save" }).click();
    await expect(page.locator("#public-url")).toHaveValue("https://board.tailnet.ts.net");
    const before = await page.request.get(`${origin}/api/settings`);
    expect(((await before.json()) as { settings?: { publicUrl?: string } }).settings?.publicUrl ?? "").toBe("");

    page.once("dialog", (dialog) => {
      expect(dialog.message()).toMatch(/lock out browser sessions/);
      void dialog.accept();
    });
    await page.locator("#settings-public-url").getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("https://board.tailnet.ts.net").first()).toBeVisible();
    const after = await page.request.get(`${origin}/api/settings`);
    expect(((await after.json()) as { settings?: { publicUrl?: string } }).settings?.publicUrl).toBe("https://board.tailnet.ts.net");
  } finally {
    server.kill("SIGTERM");
  }
});
