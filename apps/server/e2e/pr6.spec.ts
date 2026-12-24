import { expect, test } from "@playwright/test";

async function json(baseURL: string, path: string, init?: RequestInit) {
  const res = await fetch(`${baseURL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  return { res, body: await res.json() };
}

test.describe("Board PR6 UX", () => {
  test("theme, live refresh, dependencies, overdue, bulk, and shortcuts", async ({ page, baseURL }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const origin = baseURL!;
    const parent = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "PR6 parent", kind: "task", body: "Parent record" }),
    });
    const parentId = (parent.body.note as { id: string }).id;
    const child = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({
        title: "PR6 overdue child",
        kind: "task",
        parent_id: parentId,
        due_at: "2020-01-01T00:00:00.000Z",
        body: "Child record",
      }),
    });
    const childId = (child.body.note as { id: string }).id;
    const blocker = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "PR6 blocker", kind: "task" }),
    });
    const blockerId = (blocker.body.note as { id: string }).id;
    await json(origin, `/api/board/${childId}/links`, {
      method: "POST",
      body: JSON.stringify({ to_id: blockerId, kind: "blocked_by" }),
    });

    await page.goto("/#board");
    await expect(page.getByRole("heading", { name: "Board" })).toBeVisible();
    await page.getByLabel("Theme").selectOption("dark");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByLabel("Theme")).toHaveValue("dark");

    await expect(page.getByText("Live")).toBeVisible();
    await expect(page.getByRole("button", { name: /Overdue/ })).toBeVisible();
    await expect(page.getByText("PR6 overdue child")).toBeVisible();
    await expect(page.locator("tr").filter({ hasText: "PR6 overdue child" }).getByText("Overdue", { exact: true })).toBeVisible();

    await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "SSE live card", kind: "task", body: "Appears without reload" }),
    });
    await expect(page.getByText("SSE live card")).toBeVisible({ timeout: 10000 });

    await page.locator(".record-title").filter({ hasText: "PR6 overdue child" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText("Parent / Subtasks / Dependencies")).toBeVisible();
    await expect(page.getByLabel("Due Date")).toBeVisible();
    await expect(page.getByRole("button", { name: "PR6 blocker" })).toBeVisible();
    await page.getByRole("button", { name: "Close record" }).click();

    await page.locator(".record-title").filter({ hasText: "PR6 blocker" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Complete" }).click();
    await page.getByRole("button", { name: "Close record" }).click();
    await page.locator(".record-title").filter({ hasText: "PR6 overdue child" }).click();
    await expect(page.getByText('Blocker "PR6 blocker" was resolved')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/is unblocked/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.getByLabel("Select PR6 parent").check();
    await expect(page.getByRole("region", { name: "Bulk actions" })).toBeVisible();
    await page.getByLabel("Bulk set status").selectOption("done");
    await page.getByRole("button", { name: "Apply Status" }).click();
    await expect(page.locator("tr").filter({ hasText: "PR6 parent" }).getByRole("button", { name: "Done" }).first()).toBeVisible();

    await page.keyboard.press("n");
    await expect(page.getByRole("heading", { name: "New Record" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "New Record" })).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(page.getByLabel("Global search")).toBeFocused();

    await page.goto("/#keys");
    await expect(page.getByRole("heading", { name: "API Keys & Connect" })).toBeVisible();
    const snippet = page.locator("pre.code-block").first();
    await expect(snippet).toBeVisible();
    const backgrounds = await snippet.locator("code").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(backgrounds);

    expect(errors, errors.join("\n")).toEqual([]);
  });
});
