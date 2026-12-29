import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { E2E_ADMIN_PASSWORD, signInUi } from "./admin";

const NAV_ITEMS = [
  "Board",
  "Assigned to Me",
  "Opened by Me",
  "My Groups' Work",
  "Unassigned",
  "Queue / Handoffs",
  "Directory",
  "Groups & Projects",
  "API Keys & Connect",
  "Setup",
];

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

async function startInsecureServer(port: number): Promise<ChildProcess> {
  const child = spawn("node", ["dist/server/index.js"], {
    cwd: "apps/server",
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PGLITE_DATA_DIR: `/tmp/open-mcp-e2e-mobile-${port}`,
      OPEN_MCP_HOOK_KEY: "e2e-hook-encryption-key-2026",
      OPEN_MCP_SLA_SWEEP_MS: "0",
      ADMIN_PASSWORD: "",
      ADMIN_TOKEN: "",
      OPEN_MCP_INSECURE_OPEN_ADMIN: "1",
    },
    stdio: "ignore",
  });
  await waitForHealth(`http://127.0.0.1:${port}`);
  return child;
}

async function assertNavHit(page: Page, label: string) {
  const item = page.locator(".sidebar.open .nav-item").filter({ hasText: label }).first();
  await expect(item).toBeVisible();
  const box = await item.boundingBox();
  expect(box).toBeTruthy();
  const hit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("button")?.textContent ?? "";
  }, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
  expect(hit).toContain(label);
}

async function tapNav(page: Page, label: string) {
  const primary = page.locator(".bottom-nav").getByRole("button", { name: label });
  if (await primary.count()) {
    await primary.tap();
  } else {
    await page.locator(".bottom-nav").getByRole("button", { name: "More" }).tap();
    await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
    await page.locator(".more-sheet").getByRole("button", { name: label }).tap();
  }
  await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
}

async function applyTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    localStorage.setItem("open-mcp-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }, theme);
}

test("phone sidebar taps work with password login", async ({ page, baseURL }) => {
  await signInUi(page, baseURL!);
  await expect(page.locator(".bottom-nav")).toBeVisible();
  for (const label of NAV_ITEMS) {
    await tapNav(page, label);
  }
  await page.locator(".bottom-nav").getByRole("button", { name: "More" }).tap();
  await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "More" })).toHaveCount(0);
});

test("phone sidebar taps work with the insecure banner", async ({ page }) => {
  mkdirSync("/opt/cursor/artifacts", { recursive: true });
  const server = await startInsecureServer(3463);
  try {
    await page.goto("http://127.0.0.1:3463/");
    await expect(page.locator(".insecure-admin-banner")).toBeVisible();
    await expect(page.locator(".bottom-nav")).toBeVisible();

    await applyTheme(page, "light");
    await page.screenshot({ path: "/opt/cursor/artifacts/mobile-menu-closed-light.png" });
    await page.locator(".bottom-nav").getByRole("button", { name: "More" }).tap();
    await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
    await page.screenshot({ path: "/opt/cursor/artifacts/mobile-menu-open-light.png" });
    await page.locator(".more-sheet").getByRole("button", { name: "API Keys & Connect" }).tap();
    await expect(page.getByRole("heading", { name: "API Keys & Connect" })).toBeVisible();
    await page.screenshot({ path: "/opt/cursor/artifacts/mobile-api-keys-light.png" });

    await applyTheme(page, "dark");
    await page.screenshot({ path: "/opt/cursor/artifacts/mobile-api-keys-dark.png" });
    await page.locator(".bottom-nav").getByRole("button", { name: "More" }).tap();
    await page.screenshot({ path: "/opt/cursor/artifacts/mobile-menu-open-dark.png" });
    await page.locator(".drawer-backdrop").tap({ position: { x: 40, y: 80 } });
    await expect(page.getByRole("dialog", { name: "More" })).toHaveCount(0);
    await page.screenshot({ path: "/opt/cursor/artifacts/mobile-menu-closed-dark.png" });

    for (const label of NAV_ITEMS) {
      await tapNav(page, label);
    }
  } finally {
    server.kill("SIGTERM");
  }
});
