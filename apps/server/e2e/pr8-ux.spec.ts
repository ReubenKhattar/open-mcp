import { expect, test, type Page } from "@playwright/test";
import { adminJson as json } from "./admin";
import { assertNoHorizontalOverflow, isPhoneProject, openArea, signInBoard } from "./helpers";

async function applyTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((next) => {
    localStorage.setItem("open-mcp-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
  }, theme);
}

function contrastRatio(fg: string, bg: string): number {
  const parse = (value: string) => {
    const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!match) return [0, 0, 0] as const;
    return [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  };
  const lin = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = (value: string) => {
    const [r, g, b] = parse(value);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const lighter = Math.max(lum(fg), lum(bg));
  const darker = Math.min(lum(fg), lum(bg));
  return (lighter + 0.05) / (darker + 0.05);
}

test.describe("PR 8 UX lane", () => {
  test("Members v2 navigation uses route ids and confirms deletes", async ({ page, baseURL }, testInfo) => {
    await signInBoard(page, baseURL!);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    const member = await json(baseURL!, "/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: `Nav ${stamp}`, handle: `nav-${stamp}`.slice(0, 40), kind: "bot", role: "QA" }),
    });
    const memberId = (member.body.member as { id: string }).id;
    const group = await json(baseURL!, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: `Group ${stamp}` }),
    });
    const groupId = (group.body.group as { id: string }).id;
    const hook = await json(baseURL!, "/api/hooks", {
      method: "POST",
      body: JSON.stringify({ name: `Hook ${stamp}`, url: "https://example.com/hooks/audit", generateSigningSecret: true }),
    });
    expect(hook.res.ok).toBeTruthy();

    await page.goto(`${baseURL}/#/members/${memberId}`);
    await expect(page.getByRole("heading", { name: "Identity" })).toBeVisible();
    await expect(page.getByLabel("Name")).toHaveValue(`Nav ${stamp}`);
    await expect(page.getByRole("heading", { name: "Webhook" })).toBeVisible();
    await expect(page.getByText("Delivery log")).toHaveCount(0);
    await expect(page.getByLabel("Allow LAN HTTP webhook targets")).toHaveCount(0);

    await page.goto(`${baseURL}/#/members/groups/${groupId}`);
    await expect(page.getByRole("heading", { name: "Group" })).toBeVisible();
    await expect(page.getByLabel("Name")).toHaveValue(`Group ${stamp}`);

    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "Delete group" }).click();
    await expect(page.getByRole("heading", { name: "Group" })).toBeVisible();

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete group" }).click();
    await expect(page.getByRole("heading", { name: "Members" }).first()).toBeVisible();
    await expect(page.getByLabel("Group Name")).toBeVisible();

    await page.goto(`${baseURL}/#/settings/hooks`);
    await page.evaluate(() => { window.location.hash = "#/settings/hooks"; });
    await expect(page.getByRole("heading", { name: "Settings" }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Global hooks" })).toBeVisible();
    const hookRow = page.locator("#settings-hooks li").filter({ hasText: `Hook ${stamp}` });
    await expect(hookRow).toBeVisible({ timeout: 15000 });
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.evaluate((name) => {
      const row = [...document.querySelectorAll("#settings-hooks li")].find((item) => item.textContent?.includes(name));
      (row?.querySelector("button.danger") as HTMLButtonElement | undefined)?.click();
    }, `Hook ${stamp}`);
    await expect(page.locator("#settings-hooks li").filter({ hasText: `Hook ${stamp}` })).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await page.evaluate((name) => {
      const row = [...document.querySelectorAll("#settings-hooks li")].find((item) => item.textContent?.includes(name));
      (row?.querySelector("button.danger") as HTMLButtonElement | undefined)?.click();
    }, `Hook ${stamp}`);
    await expect(page.getByText(`Hook ${stamp}`)).toHaveCount(0);

    await page.goto(`${baseURL}/#/settings/network`);
    await expect(page.getByLabel("Allow LAN HTTP webhook targets")).toBeVisible();
    await page.goto(`${baseURL}/#/settings/delivery`);
    await expect(page.getByRole("heading", { name: "Delivery", exact: true })).toBeVisible();
  });

  test("Connect uses cards on the phone and a table on desktop", async ({ page, baseURL }, testInfo) => {
    await signInBoard(page, baseURL!);
    await json(baseURL!, "/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: `card-${testInfo.project.name}-${Date.now()}`, note: "phone card" }),
    });
    await openArea(page, "Connect");
    if (isPhoneProject(testInfo)) {
      await expect(page.locator(".key-card").first()).toBeVisible();
      await expect(page.locator(".desktop-connect table.data-table")).toHaveCount(0);
      await assertNoHorizontalOverflow(page);
    } else {
      await expect(page.locator(".desktop-connect table.data-table").first()).toBeVisible();
    }
  });

  test("audit paging appends and parses the audit payload", async ({ page, baseURL }, testInfo) => {
    await signInBoard(page, baseURL!);
    for (let i = 0; i < 51; i += 1) {
      await json(baseURL!, "/api/allowed-hosts", {
        method: "POST",
        body: JSON.stringify({ host: `audit-${testInfo.project.name}-${Date.now()}-${i}.example`, confirm: true }),
      });
    }
    const listed = await json(baseURL!, "/api/audit?limit=50", { headers: { "X-Open-MCP-Space": "board" } });
    expect(listed.res.status).toBe(200);
    expect(Array.isArray(listed.body.audit)).toBe(true);
    expect((listed.body.audit as unknown[]).length).toBe(50);
    expect(listed.body.nextCursor).toBeTruthy();

    await page.goto(`${baseURL}/#/settings/audit`);
    await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    if (isPhoneProject(testInfo)) {
      await expect(page.locator(".audit-card").first()).toBeVisible();
      const before = await page.locator(".audit-card").count();
      expect(before).toBeGreaterThan(0);
      await page.locator("[data-testid='audit-sentinel']").scrollIntoViewIfNeeded();
      await expect.poll(async () => page.locator(".audit-card").count()).toBeGreaterThan(before);
    } else {
      await expect(page.locator("#settings-audit table.data-table")).toBeVisible();
      const before = await page.locator("#settings-audit tbody tr").count();
      expect(before).toBe(50);
      await page.getByRole("button", { name: /Next|Load more/ }).click();
      await expect.poll(async () => page.locator("#settings-audit tbody tr").count()).toBeGreaterThan(before);
    }
  });

  test("record and comment lists page with infinite scroll or load more", async ({ page, baseURL }, testInfo) => {
    await signInBoard(page, baseURL!);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    let lastId = "";
    for (let i = 0; i < 51; i += 1) {
      const created = await json(baseURL!, "/api/board", {
        method: "POST",
        body: JSON.stringify({ title: `Page ${stamp} ${i}`, kind: "task", body: "paged" }),
      });
      lastId = (created.body.note as { id: string }).id;
    }
    for (let i = 0; i < 51; i += 1) {
      const current = await json(baseURL!, `/api/board/${lastId}`);
      const version = (current.body.note as { version: number }).version;
      await json(baseURL!, `/api/board/${lastId}/comment`, {
        method: "POST",
        headers: { "If-Match": `"${version}"` },
        body: JSON.stringify({ comment: `Comment ${stamp} ${i}` }),
      });
    }

    await page.goto(`${baseURL}/#/work`);
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    if (isPhoneProject(testInfo)) {
      const before = await page.locator(".record-card").count();
      expect(before).toBeLessThanOrEqual(50);
      await page.locator("[data-testid='records-sentinel']").scrollIntoViewIfNeeded();
      await expect.poll(async () => page.locator(".record-card").count()).toBeGreaterThan(before);
    } else {
      const before = await page.locator(".data-table tbody tr").count();
      expect(before).toBeLessThanOrEqual(50);
      const more = page.getByRole("button", { name: /Load more|Next/ });
      await expect(more).toBeVisible();
      await more.click();
      await expect.poll(async () => page.locator(".data-table tbody tr").count(), { timeout: 15000 }).toBeGreaterThan(before);
    }

    expect(lastId).toBeTruthy();
    await page.goto(`${baseURL}/#/work/record/${lastId}`);
    await expect(page.locator(".record-drawer, [role='dialog']").first()).toBeVisible();
    const commentsBefore = await page.locator(".activity-item").count();
    expect(commentsBefore).toBeLessThanOrEqual(50);
    if (isPhoneProject(testInfo)) {
      await page.locator("[data-testid='comments-sentinel']").scrollIntoViewIfNeeded();
    } else {
      await page.getByRole("dialog").getByRole("button", { name: "Load more" }).click();
    }
    await expect.poll(async () => page.locator(".activity-item").count()).toBeGreaterThan(commentsBefore);
  });

  test("primary buttons meet 4.5:1 contrast in light and dark", async ({ page, baseURL }) => {
    await signInBoard(page, baseURL!);
    await openArea(page, "Connect");
    for (const theme of ["light", "dark"] as const) {
      await applyTheme(page, theme);
      const button = page.getByRole("button", { name: "Create key" }).first();
      await expect(button).toBeVisible();
      const colors = await button.evaluate((node) => {
        const style = getComputedStyle(node);
        return { color: style.color, background: style.backgroundColor };
      });
      expect(contrastRatio(colors.color, colors.background), `${theme} primary contrast`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
