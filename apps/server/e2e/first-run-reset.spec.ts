import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { E2E_ADMIN_PASSWORD } from "./admin";
import { allocatePort, startServer } from "./helpers";

async function signInWithoutSkipping(page: import("@playwright/test").Page, origin: string) {
  await page.goto(origin);
  const password = page.getByLabel("Admin Password");
  const frame = page.locator(".app-frame, .first-run-frame").first();
  await expect(password.or(frame)).toBeVisible();
  if (await password.isVisible().catch(() => false)) {
    await password.fill(E2E_ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
  }
  await frame.waitFor();
}

test("resetting first run on an existing install shows the wizard and keeps data", async ({ page }) => {
  const port = await allocatePort();
  const origin = `http://127.0.0.1:${port}`;
  const dataDir = `/tmp/open-mcp-e2e-first-run-reset-${port}`;
  let server = await startServer(port, {
    PGLITE_DATA_DIR: dataDir,
    ADMIN_PASSWORD: E2E_ADMIN_PASSWORD,
    OPEN_MCP_E2E_KEEP_DATA: "1",
  });
  try {
    await signInWithoutSkipping(page, origin);
    if (await page.getByRole("heading", { name: "First run" }).isVisible().catch(() => false)) {
      await page.getByRole("button", { name: "Skip" }).click();
    }
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();

    const created = await page.request.post(`${origin}/api/board`, {
      headers: { origin, "content-type": "application/json", "X-Open-MCP-Space": "spc_default" },
      data: { title: "Survives first-run reset", kind: "task" },
    });
    expect(created.ok()).toBeTruthy();

    server.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 800));
    const reset = spawnSync(process.execPath, ["scripts/reset-first-run.mjs"], {
      cwd: process.cwd(),
      env: { ...process.env, PGLITE_DATA_DIR: dataDir, OPEN_MCP_HOOK_KEY: "e2e-hook-encryption-key-2026" },
      encoding: "utf8",
    });
    expect(reset.status, `${reset.stderr}\n${reset.stdout}`).toBe(0);
    expect(reset.stdout).toContain("First run reset to step one.");
    expect(reset.stdout).toContain("Restart the server");

    server = await startServer(port, {
      PGLITE_DATA_DIR: dataDir,
      ADMIN_PASSWORD: E2E_ADMIN_PASSWORD,
      OPEN_MCP_E2E_KEEP_DATA: "1",
    });
    await page.context().clearCookies();
    await signInWithoutSkipping(page, origin);
    await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
    await expect(page.getByLabel("New admin password")).toHaveCount(0);
    await expect(page.getByLabel("Owner name")).not.toHaveValue("");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("button", { name: "Add a bot and connect it" })).toBeVisible();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    await expect(page.getByText("Survives first-run reset")).toBeVisible();

    const login = await page.request.post(`${origin}/api/auth/login`, {
      headers: { origin, "content-type": "application/json" },
      data: { password: E2E_ADMIN_PASSWORD },
    });
    expect(login.ok()).toBeTruthy();
  } finally {
    server.kill("SIGTERM");
  }
});
