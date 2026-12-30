import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { E2E_ADMIN_PASSWORD } from "./admin";
import { allocatePort, screenshotPath } from "./helpers";

async function waitForHealth(url: string) {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function startServer(port: number, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn("node", ["dist/server/index.js"], {
    cwd: "apps/server",
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PGLITE_DATA_DIR: `/tmp/open-mcp-e2e-admin-${port}`,
      OPEN_MCP_HOOK_KEY: "e2e-hook-encryption-key-2026",
      OPEN_MCP_SLA_SWEEP_MS: "0",
      ADMIN_PASSWORD: "",
      ADMIN_TOKEN: "",
      ...env,
    },
    stdio: "ignore",
  });
  await waitForHealth(`http://127.0.0.1:${port}`);
  return child;
}

async function applyTheme(page: import("@playwright/test").Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    localStorage.setItem("open-mcp-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }, theme);
}

test("locked page, login, and insecure admin banner", async ({ page, baseURL }) => {
  const lockedPort = await allocatePort();
  const insecurePort = await allocatePort();
  const locked = await startServer(lockedPort, { OPEN_MCP_INSECURE_OPEN_ADMIN: "" });
  const insecure = await startServer(insecurePort, { OPEN_MCP_INSECURE_OPEN_ADMIN: "1" });
  try {
    await page.goto(`http://127.0.0.1:${lockedPort}/`);
    await expect(page.getByRole("heading", { name: /Admin locked/ })).toBeVisible();
    await applyTheme(page, "light");
    await page.locator(".locked-card").screenshot({ path: screenshotPath("admin-locked-light.png") });
    await applyTheme(page, "dark");
    await page.locator(".locked-card").screenshot({ path: screenshotPath("admin-locked-dark.png") });

    await page.goto(baseURL!);
    await expect(page.getByRole("heading", { name: /Sign In/ })).toBeVisible();
    await applyTheme(page, "light");
    await page.locator(".login-card").screenshot({ path: screenshotPath("admin-login-light.png") });
    await applyTheme(page, "dark");
    await page.locator(".login-card").screenshot({ path: screenshotPath("admin-login-dark.png") });
    await page.getByLabel("Admin Password").fill(E2E_ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await expect(page.locator(".app-frame")).toBeVisible();
    if (await page.getByRole("heading", { name: "First run" }).isVisible().catch(() => false)) {
      await page.getByRole("button", { name: "Skip" }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    }
    if (test.info().project.name === "desktop") {
      await expect(page.getByRole("button", { name: /sign out/i })).toBeVisible();
    }

    await page.goto(`http://127.0.0.1:${insecurePort}/`);
    await expect(page.locator(".insecure-admin-banner")).toBeVisible();
    await expect(page.getByRole("heading", { name: /First run|Work|Sign In/ }).first()).toBeVisible();
    await applyTheme(page, "light");
    await expect(page.locator(".insecure-admin-banner")).toBeVisible();
    await page.screenshot({ path: screenshotPath("admin-insecure-banner-light.png") });
    await applyTheme(page, "dark");
    await expect(page.locator(".insecure-admin-banner")).toBeVisible();
    await page.screenshot({ path: screenshotPath("admin-insecure-banner-dark.png") });
  } finally {
    locked.kill("SIGTERM");
    insecure.kill("SIGTERM");
  }
});
