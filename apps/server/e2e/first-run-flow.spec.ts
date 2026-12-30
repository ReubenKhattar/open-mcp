import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { isPhoneProject, openArea, startServer } from "./helpers";

function portFor(testInfo: TestInfo, base: number): number {
  if (testInfo.project.name === "iphone-se") return base + 1;
  if (testInfo.project.name === "iphone-15-pro-max") return base + 2;
  return base;
}

async function startFresh(port: number) {
  return startServer(port, {
    OPEN_MCP_INSECURE_OPEN_ADMIN: "1",
    ADMIN_PASSWORD: "",
    OPEN_MCP_OWNER_NAME: "Roob",
    OPEN_MCP_OWNER_HANDLE: "roob",
  });
}

async function setPassword(page: Page, password: string) {
  await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
  await page.getByLabel("New admin password").fill(password);
  await page.getByLabel("Confirm admin password").fill(password);
  await page.getByLabel(/OPEN_MCP_HOOK_KEY/).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Owner, timezone, and Spaces")).toBeVisible();
}

async function saveOwnerTimezoneSpaces(page: Page) {
  await page.getByLabel("Owner name").fill("Roob Owner");
  await page.getByLabel("Owner handle").fill("roob");
  await page.getByLabel("Timezone").fill("America/New_York");
  await page.getByLabel("Space name").fill("Personal");
  await page.getByLabel("Add Space").fill("Work");
  await page.getByRole("button", { name: "Add Space" }).click();
  await expect(page.getByText("Work")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("button", { name: "Add a bot and connect it" })).toBeVisible();
}

test.describe("Board v2 first-run flow", () => {
  test("fresh board first run saves every step, shows the key once, and connects", async ({ page }, testInfo) => {
    const port = portFor(testInfo, 3490);
    const origin = `http://127.0.0.1:${port}`;
    const password = "fresh-install-password";
    const server = await startFresh(port);
    try {
      await page.goto(origin);
      await setPassword(page, password);
      await saveOwnerTimezoneSpaces(page);

      const login = await fetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ password }),
      });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const headers = { cookie, origin, "content-type": "application/json", "X-Open-MCP-Space": "spc_default" };

      const members = await fetch(`${origin}/api/directory`, { headers }).then((res) => res.json()) as { members: { name: string; handle: string }[] };
      expect(members.members.some((member) => member.name === "Roob Owner" && member.handle === "roob")).toBe(true);
      const settings = await fetch(`${origin}/api/settings`, { headers }).then((res) => res.json()) as { settings: { timezone?: string } };
      expect(settings.settings.timezone).toBe("America/New_York");
      const spaces = await fetch(`${origin}/api/spaces`, { headers }).then((res) => res.json()) as { spaces: { name: string }[] };
      expect(spaces.spaces.some((space) => space.name === "Personal")).toBe(true);
      expect(spaces.spaces.some((space) => space.name === "Work")).toBe(true);

      await page.getByRole("button", { name: "Add a bot and connect it" }).click();
      await page.getByLabel("Name").fill("Alfred");
      await page.getByLabel("Handle").fill("alfred");
      await page.getByLabel("Role").fill("Chief of Staff");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText("Create a key")).toBeVisible();

      const afterBot = await fetch(`${origin}/api/directory`, { headers }).then((res) => res.json()) as { members: { handle: string; kind: string }[] };
      expect(afterBot.members.some((member) => member.handle === "alfred" && member.kind === "bot")).toBe(true);

      await page.getByLabel("Key label").fill("alfred");
      await page.getByRole("button", { name: "Create key" }).click();
      const secret = (await page.locator("[data-first-run-secret]").innerText()).trim();
      expect(secret.startsWith("omcp_")).toBe(true);
      await expect(page.getByText("This key is shown once. Store it in the client. Board cannot show it again.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();

      const mcp = await fetch(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
      });
      expect(mcp.status).toBe(200);
      const mcpBody = await mcp.json() as { result?: { serverInfo?: { name?: string } } };
      expect(mcpBody.result?.serverInfo?.name).toBeTruthy();

      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.locator("[data-first-run-secret]")).toHaveCount(0);
      await expect(page.locator("[data-first-run-snippet]")).toContainText(secret);
      await expect(page.getByRole("button", { name: "Copy snippet" })).toBeVisible();
      await page.getByRole("button", { name: "Test connection" }).click();
      await expect(page.locator("[data-first-run-test]")).toContainText("Pass");
      await expect(page.locator("[data-first-run-test]")).toContainText("initialize succeeded");

      await page.getByRole("button", { name: "Done" }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();

      await page.reload();
      await expect(page.locator("[data-first-run-secret]")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("reload mid-flow resumes at the first incomplete step", async ({ page }, testInfo) => {
    const port = portFor(testInfo, 3500);
    const origin = `http://127.0.0.1:${port}`;
    const server = await startFresh(port);
    try {
      await page.goto(origin);
      await setPassword(page, "fresh-install-password");
      await saveOwnerTimezoneSpaces(page);
      await page.reload();
      await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Add a bot and connect it" })).toBeVisible();
      await expect(page.getByText("Owner, timezone, and Spaces")).toHaveCount(0);
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("restart from Settings sends the first-run PATCH and starts over", async ({ page }, testInfo) => {
    const port = portFor(testInfo, 3510);
    const origin = `http://127.0.0.1:${port}`;
    const password = "fresh-install-password";
    const server = await startFresh(port);
    try {
      await page.goto(origin);
      await setPassword(page, password);
      await page.getByRole("button", { name: "Skip" }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
      await openArea(page, "Settings");
      page.once("dialog", (dialog) => dialog.accept());
      const patch = page.waitForRequest((request) => request.url().includes("/api/first-run") && request.method() === "PATCH");
      await page.getByRole("button", { name: "Restart first run" }).click();
      const request = await patch;
      expect(request.postDataJSON()).toMatchObject({ status: "in_progress", step: "restart" });
      await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
      await expect(page.getByText("Owner, timezone, and Spaces")).toBeVisible();
      await expect(page.getByLabel("New admin password")).toHaveCount(0);
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("first-run phone controls keep 16px inputs and 44px targets", async ({ page }, testInfo) => {
    test.skip(!isPhoneProject(testInfo) && testInfo.project.name !== "desktop", "phone and desktop");
    const port = portFor(testInfo, 3520);
    const server = await startFresh(port);
    try {
      await page.goto(`http://127.0.0.1:${port}`);
      await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
      if (isPhoneProject(testInfo)) {
        const sizes = await page.evaluate(() => [...document.querySelectorAll("input, select, textarea")].map((el) => getComputedStyle(el).fontSize));
        for (const size of sizes) expect(Number.parseFloat(size)).toBeGreaterThanOrEqual(16);
        const buttons = page.locator(".first-run-screen button");
        const count = await buttons.count();
        for (let i = 0; i < count; i += 1) {
          const box = await buttons.nth(i).boundingBox();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        }
      }
    } finally {
      server.kill("SIGTERM");
    }
  });
});
