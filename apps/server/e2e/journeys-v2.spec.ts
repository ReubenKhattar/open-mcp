import { expect, test } from "@playwright/test";
import { adminJson as json, loginAdmin } from "./admin";
import { isPhoneProject, openArea, signInBoard, startServer } from "./helpers";


test.describe("Board v2 journeys", () => {
  test("upgrade install skips the first-run wizard", async ({ page }, testInfo) => {
    const port = testInfo.project.name === "desktop" ? 3484 : testInfo.project.name === "iphone-se" ? 3485 : 3486;
    const password = "upgrade-admin-password";
    const dataDir = `/tmp/open-mcp-e2e-upgrade-${port}`;
    const first = await startServer(port, { ADMIN_PASSWORD: password, PGLITE_DATA_DIR: dataDir });
    first.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const { createRequire } = await import("node:module");
    const require = createRequire(new URL("../../../packages/mcp-core/package.json", import.meta.url));
    const { PGlite } = require("@electric-sql/pglite") as { PGlite: new (path: string) => { query: (sql: string) => Promise<unknown>; close: () => Promise<void> } };
    const db = new PGlite(dataDir);
    await db.query("delete from board_settings where key in ('install_kind', 'first_run')");
    await db.close();
    const server = await startServer(port, { ADMIN_PASSWORD: password, PGLITE_DATA_DIR: dataDir, OPEN_MCP_E2E_KEEP_DATA: "1" });
    const origin = `http://127.0.0.1:${port}`;
    try {
      const login = await fetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ password }),
      });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const firstRun = await fetch(`${origin}/api/first-run`, { headers: { cookie } });
      expect(firstRun.status, "GET /api/first-run").toBe(200);
      expect(firstRun.headers.get("content-type") ?? "", "GET /api/first-run content-type").toMatch(/json/);
      const body = await firstRun.json() as { status?: string; installKind?: string; install_kind?: string };
      expect(body.installKind ?? body.install_kind).toBe("upgrade");
      expect(["done", "skipped"]).toContain(body.status);

      await page.goto(origin);
      await page.getByLabel("Admin Password").fill(password);
      await page.getByRole("button", { name: "Sign In" }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "First run" })).toHaveCount(0);
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("fresh install opens first run, sets a password, and can skip after that", async ({ page }, testInfo) => {
    const port = isPhoneProject(testInfo) ? 3472 : 3473;
    const server = await startServer(port, {
      OPEN_MCP_INSECURE_OPEN_ADMIN: "1",
      ADMIN_PASSWORD: "",
      OPEN_MCP_OWNER_NAME: "Roob",
      OPEN_MCP_OWNER_HANDLE: "roob",
    });
    try {
      await page.goto(`http://127.0.0.1:${port}/`);
      await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
      await expect(page.locator(".insecure-admin-banner")).toBeVisible();
      await page.getByLabel("New admin password").fill("fresh-install-password");
      await page.getByLabel("Confirm admin password").fill("fresh-install-password");
      await page.getByLabel(/OPEN_MCP_HOOK_KEY/).check();
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText("Owner, timezone, and Spaces")).toBeVisible();
      await page.getByRole("button", { name: "Skip" }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "First run" })).toHaveCount(0);
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("add a bot from Members", async ({ page, baseURL }, testInfo) => {
    await signInBoard(page, baseURL!);
    await openArea(page, "Members");
    const handle = `bot-${testInfo.project.name}-${Date.now()}`;
    const name = `Playwright Bot ${handle}`;
    const add = page.getByRole("button", { name: "Add member" }).first();
    if (await add.isVisible().catch(() => false) && !(await page.locator("#directory-name").isVisible().catch(() => false))) {
      await add.click();
    }
    await page.locator("#directory-name").fill(name);
    await page.locator("#directory-handle").fill(handle);
    await page.locator("#directory-role").fill("Chief of Staff");
    await page.locator("form").getByRole("button", { name: /Add member|Onboard member/ }).click();
    if (testInfo.project.name === "desktop") {
      await expect(page.getByRole("heading", { name: "Identity" })).toBeVisible();
      await expect(page.getByLabel("Name")).toHaveValue(name);
      await expect(page.getByLabel("Handle")).toHaveValue(handle);
    } else {
      await expect(page.locator(".member-card").filter({ hasText: name })).toBeVisible();
      await expect(page.getByText(`@${handle}`)).toBeVisible();
    }
  });

  test("create a key and show the secret once", async ({ page, baseURL }, testInfo) => {
    await signInBoard(page, baseURL!);
    await openArea(page, "Connect");
    const label = `once-${testInfo.project.name}-${Date.now()}`;
    await page.locator("#key-label").fill(label);
    const note = page.getByLabel("Note").or(page.getByPlaceholder("Where this key is used"));
    if (await note.first().isVisible().catch(() => false)) await note.first().fill("Playwright show-once");
    await page.getByRole("button", { name: /Create key|Generate Key/ }).click();
    await expect(page.getByText("This key is shown once. Store it in the client. Board cannot show it again.")).toBeVisible();
    const secret = (await page.locator("pre, code").filter({ hasText: /^omcp_/ }).first().innerText()).trim();
    expect(secret.startsWith("omcp_")).toBe(true);
    expect(secret.length).toBeGreaterThan(20);
    await page.reload();
    await expect(page.getByText(secret)).toHaveCount(0);
    await expect(page.getByText(label)).toBeVisible();
  });

  test("connect endpoints cover same machine, container, and other devices", async ({ page, baseURL }) => {
    await signInBoard(page, baseURL!);
    await openArea(page, "Connect");
    await expect(page.getByRole("button", { name: /Same machine/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Container/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Other devices/i })).toBeVisible();
    await page.getByRole("button", { name: /Same machine/i }).click();
    await expect(page.getByText(/127\.0\.0\.1:\d+\/mcp/)).toBeVisible();
    await page.getByRole("button", { name: /Container/i }).click();
    await expect(page.getByText(/host\.docker\.internal:\d+\/mcp/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Rakazo/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Claude Desktop/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Cursor/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Test connection/i })).toBeVisible();
  });

  test("stale save shows the conflict message", async ({ browser, baseURL }) => {
    const origin = baseURL!;
    const created = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Conflict record", kind: "task", body: "Original body" }),
    });
    const id = (created.body.note as { id: string }).id;

    const first = await browser.newPage();
    const second = await browser.newPage();
    try {
      await signInBoard(first, origin);
      await signInBoard(second, origin);
      await first.goto(`${origin}/#/work/record/${id}`);
      await second.goto(`${origin}/#/work/record/${id}`);
      await expect(first.getByRole("dialog").first()).toBeVisible();
      await expect(second.getByRole("dialog").first()).toBeVisible();

      await first.getByRole("dialog").getByRole("button", { name: "Edit" }).click();
      await second.getByRole("dialog").getByRole("button", { name: "Edit" }).click();
      const firstBody = first.getByRole("dialog").locator("textarea").first();
      await firstBody.fill("Saved by the first browser");
      await first.getByRole("dialog").getByRole("button", { name: /Save/ }).first().click({ timeout: 10000 });

      const secondBody = second.getByRole("dialog").locator("textarea").first();
      await secondBody.fill("Saved by the second browser");
      await second.getByRole("dialog").getByRole("button", { name: /Save/ }).first().click({ timeout: 10000 });
      await expect(second.getByText("This record changed while you were editing.")).toBeVisible();
      await expect(second.getByRole("button", { name: "Reload" })).toBeVisible();
      await expect(second.getByRole("button", { name: "Review diff" })).toBeVisible();
      await expect(second.getByRole("button", { name: "Overwrite" })).toBeVisible();
    } finally {
      await first.close();
      await second.close();
    }
  });

  test("archive a record and restore it from Archived", async ({ page, baseURL }) => {
    await signInBoard(page, baseURL!);
    const title = `Archive restore ${Date.now()}`;
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title, kind: "task", body: "Archive me" }),
    });
    const id = (created.body.note as { id: string }).id;
    await page.goto(`${baseURL}/#/work/record/${id}`);
    const dialog = page.getByRole("dialog").first();
    await expect(dialog).toBeVisible();
    const drawerArchive = page.locator(".record-drawer").getByRole("button", { name: "Archive" });
    if (await drawerArchive.isVisible().catch(() => false)) await drawerArchive.click();
    else await page.locator(".sheet-actions").getByRole("button", { name: "Archive" }).click();
    const confirm = page.getByRole("button", { name: /Confirm archive/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await page.goto(`${baseURL}/#/work?view=archived`);
    const archivedTab = page.getByRole("tab", { name: /Archived/ });
    if (await archivedTab.isVisible().catch(() => false)) await archivedTab.click();
    await expect(page.getByText(title).first()).toBeVisible();
    await page.locator(".record-title, .record-card-open").filter({ hasText: title }).first().click({ timeout: 10000 });
    await page.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
    await page.goto(`${baseURL}/#/work`);
    await expect(page.getByText(title)).toBeVisible();
  });

  test("insecure banner offers set password", async ({ page }, testInfo) => {
    const port = isPhoneProject(testInfo) ? 3474 : 3475;
    const server = await startServer(port, { OPEN_MCP_INSECURE_OPEN_ADMIN: "1", ADMIN_PASSWORD: "" });
    try {
      await page.goto(`http://127.0.0.1:${port}/#/work`);
      const banner = page.locator(".insecure-admin-banner");
      await expect(banner).toBeVisible();
      await expect(banner).toContainText("Admin is open without a password.");
      await banner.getByRole("button", { name: /Set admin password|How to set a password/ }).click();
      await expect(page.getByLabel(/New admin password|New password/i)).toBeVisible();
    } finally {
      server.kill("SIGTERM");
    }
  });
});
