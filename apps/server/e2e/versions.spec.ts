import { expect, test } from "@playwright/test";

import { adminJson as json, signInUi } from "./admin";

test.describe("Board version UI", () => {
  test.use({ serviceWorkers: "block" });
  test("keeps drafts, shows live conflicts, and refreshes after links", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);
    const stamp = Date.now();
    const first = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Version UI ${stamp}`, body: "Original body", kind: "task" }),
    });
    const second = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Version link ${stamp}`, body: "Link target", kind: "task" }),
    });
    const note = first.body.note as { id: string; version: number };
    const target = second.body.note as { id: string; title: string };

    await page.goto("/#board");
    await page.getByText(`Version UI ${stamp}`).click();
    await expect(page.getByRole("dialog")).toBeVisible();

    await page.getByLabel("Link target record").selectOption(target.id);
    await page.getByRole("button", { name: "Add link" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: target.title })).toBeVisible();
    await expect(page.getByText("This record changed while you were editing.")).toHaveCount(0);

    await page.getByRole("button", { name: "Edit" }).click();
    await page.locator("#drawer-title").fill(`Draft title ${stamp}`);
    const live = await json(origin, `/api/board/${note.id}`);
    await json(origin, `/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${(live.body.note as { version: number }).version}"` },
      body: JSON.stringify({ body: "Changed underneath" }),
    });
    await expect(page.getByText("This record changed while you were editing.")).toBeVisible({ timeout: 10000 });
    await expect(page.locator("#drawer-title")).toHaveValue(`Draft title ${stamp}`);

    await expect(page.locator("#record-save")).toBeDisabled();
    await expect(page.getByText("This record changed while you were editing.")).toBeVisible();
    await expect(page.locator("#drawer-title")).toHaveValue(`Draft title ${stamp}`);

    await page.getByPlaceholder("Add a work note. Caller and Watch List are notified unless you are the actor.").fill(`Draft comment ${stamp}`);
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(page.getByPlaceholder("Add a work note. Caller and Watch List are notified unless you are the actor.")).toHaveValue(`Draft comment ${stamp}`);
  });

  test("keeps the draft and saves after the drawer's own link", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);
    const stamp = Date.now();
    const first = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Own link ${stamp}`, body: "Original body", kind: "task" }),
    });
    const second = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Own link target ${stamp}`, body: "Link target", kind: "task" }),
    });
    const target = second.body.note as { id: string; title: string };
    void first;

    await page.goto("/#board");
    await page.getByText(`Own link ${stamp}`).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();
    await page.locator("#drawer-title").fill(`Saved after link ${stamp}`);
    await page.getByLabel("Link target record").selectOption(target.id);
    await page.getByRole("button", { name: "Add link" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: target.title })).toBeVisible();
    await expect(page.getByText("This record changed while you were editing.")).toHaveCount(0);
    await expect(page.locator("#drawer-title")).toHaveValue(`Saved after link ${stamp}`);
    await page.locator("#record-save").click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: `Saved after link ${stamp}` })).toBeVisible();
    await expect(page.getByText("This record changed while you were editing.")).toHaveCount(0);
  });

  test("does not adopt a remote version after the drawer's own link", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);
    const stamp = Date.now();
    const first = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Race link ${stamp}`, body: "Original body", kind: "task" }),
    });
    const second = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Race target ${stamp}`, body: "Link target", kind: "task" }),
    });
    const note = first.body.note as { id: string };
    const target = second.body.note as { id: string; title: string };

    let remotePatched = false;
    await page.route(`**/api/board/${note.id}/links`, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const payload = await response.text();
      const live = await json(origin, `/api/board/${note.id}`);
      const remote = await json(origin, `/api/board/${note.id}`, {
        method: "PATCH",
        headers: { "If-Match": `"${(live.body.note as { version: number }).version}"` },
        body: JSON.stringify({ body: `Remote during link ${stamp}` }),
      });
      if (remote.res.status !== 200) {
        throw new Error(`Remote edit failed: ${remote.res.status} ${JSON.stringify(remote.body)}`);
      }
      remotePatched = true;
      const headers = { ...response.headers() };
      delete headers["content-encoding"];
      delete headers["content-length"];
      await route.fulfill({
        status: response.status(),
        headers,
        body: payload,
      });
    });

    await page.goto(`/#/work/record/${encodeURIComponent(note.id)}`);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(page.locator("#drawer-title")).toBeVisible();
    await page.locator("#drawer-title").fill(`Draft after race ${stamp}`);
    await expect(page.getByLabel("Link target record").locator(`option[value="${target.id}"]`)).toHaveCount(1);
    await page.getByLabel("Link target record").selectOption(target.id);
    const linked = page.waitForResponse((res) => res.url().includes(`/api/board/${note.id}/links`) && res.request().method() === "POST");
    await page.getByRole("button", { name: "Add link" }).click();
    await linked;
    expect(remotePatched).toBe(true);
    await expect(page.getByText("This record changed while you were editing.")).toBeVisible({ timeout: 10000 });
    await expect(page.locator("#drawer-title")).toHaveValue(`Draft after race ${stamp}`);
    const save = page.locator("#record-save");
    await expect(save).toBeDisabled();
    const after = await json(origin, `/api/board/${note.id}`);
    expect((after.body.note as { body: string; title: string }).body).toBe(`Remote during link ${stamp}`);
    expect((after.body.note as { title: string }).title).toBe(`Race link ${stamp}`);
    await expect(page.getByText("This record changed while you were editing.")).toBeVisible();
  });

  test("keeps bulk conflict messages after reload", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);
    const stamp = Date.now();
    const created = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Bulk conflict ${stamp}`, kind: "task", status: "open" }),
    });
    const note = created.body.note as { id: string; version: number };
    await page.goto("/#board");
    await expect(page.getByLabel(`Select Bulk conflict ${stamp}`)).toBeVisible();
    await page.getByLabel(`Select Bulk conflict ${stamp}`).check();
    await expect(page.getByRole("region", { name: "Bulk actions" })).toBeVisible();
    await json(origin, `/api/board/${note.id}`, {
      method: "PATCH",
      headers: { "If-Match": `"${note.version}"` },
      body: JSON.stringify({ body: "Someone else edited" }),
    });
    await page.getByLabel("Bulk set status").selectOption("done");
    await expect(page.getByText(`Bulk conflict ${stamp} changed while you were editing.`)).toBeVisible();
  });
});
