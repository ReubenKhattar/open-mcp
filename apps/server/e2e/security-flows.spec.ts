import { expect, test } from "@playwright/test";
import { adminJson as json } from "./admin";
import { isPhoneProject, openArea, signInBoard } from "./helpers";

async function createSpace(origin: string, name: string, slug: string) {
  const created = await json(origin, "/api/spaces", {
    method: "POST",
    body: JSON.stringify({ name, slug }),
  });
  expect(created.res.ok, JSON.stringify(created.body)).toBeTruthy();
  return created.body.space as { id: string; name: string; slug: string };
}

async function jsonInSpace(origin: string, path: string, spaceId: string, init?: RequestInit) {
  return json(origin, path, {
    ...init,
    headers: { "X-Open-MCP-Space": spaceId, ...(init?.headers ?? {}) },
  });
}

async function switchToSpace(page: import("@playwright/test").Page, name: string, phone: boolean) {
  if (phone) {
    const switcher = page.locator("button.space-switcher");
    await expect(switcher).toBeVisible();
    await switcher.tap();
    await page.getByRole("button", { name, exact: true }).click();
  } else {
    await page.getByLabel("Space").selectOption({ label: name });
  }
}

test.describe("security review flows", () => {
  test("[blocker:default-reset] Default Space reset leaves Work records and keys intact", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "default-reset" });
    const origin = baseURL!;
    await signInBoard(page, origin);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    const work = await createSpace(origin, `Work ${stamp}`, `work-${stamp}`);

    const defaultTitle = `Default keep-check ${stamp}`;
    const workTitle = `Work keep ${stamp}`;
    const defaultRecord = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: defaultTitle, kind: "task", body: "default" }),
    });
    expect(defaultRecord.res.status).toBe(201);
    const workRecord = await jsonInSpace(origin, "/api/board", work.id, {
      method: "POST",
      body: JSON.stringify({ title: workTitle, kind: "task", body: "work" }),
    });
    expect(workRecord.res.status).toBe(201);

    const defaultKey = await json(origin, "/api/keys", {
      method: "POST",
      body: JSON.stringify({ label: `default-key-${stamp}` }),
    });
    expect(defaultKey.res.ok).toBeTruthy();
    const workKey = await jsonInSpace(origin, "/api/keys", work.id, {
      method: "POST",
      body: JSON.stringify({ label: `work-key-${stamp}` }),
    });
    expect(workKey.res.ok, JSON.stringify(workKey.body)).toBeTruthy();

    await page.goto(`${origin}/#/settings/danger`);
    await expect(page.locator("#settings-danger")).toBeVisible();
    await page.locator("#reset-confirm").fill("Default");
    await page.locator("#settings-danger").getByRole("button", { name: "Reset" }).click();
    await expect(page.locator(".app-frame")).toBeVisible();
    await page.goto(`${origin}/#/work`);
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();

    const defaultList = await json(origin, "/api/board");
    const defaultNotes = (defaultList.body.notes as { title: string }[]) ?? [];
    expect(defaultNotes.some((note) => note.title === defaultTitle)).toBeFalsy();

    const workList = await jsonInSpace(origin, "/api/board", work.id);
    const workNotes = (workList.body.notes as { title: string }[]) ?? [];
    expect(workNotes.some((note) => note.title === workTitle)).toBeTruthy();

    const workKeys = await jsonInSpace(origin, "/api/keys", work.id);
    const labels = ((workKeys.body.keys as { label: string; status?: string }[]) ?? []).map((key) => key.label);
    expect(labels).toContain(`work-key-${stamp}`);
  });

  test("[blocker:work-key-rotate] rotating a Work key from the Work Space then one-tap revoke succeeds", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "work-key-rotate" });
    const origin = baseURL!;
    await signInBoard(page, origin);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    const work = await createSpace(origin, `Work ${stamp}`, `work-key-${stamp}`);
    await page.reload();
    await switchToSpace(page, work.name, isPhoneProject(testInfo));
    await openArea(page, "Connect");

    const label = `work-rotate-${stamp}`;
    await page.locator("#key-label").fill(label);
    await page.getByRole("button", { name: /Create key|Generate Key/ }).click();
    await expect(page.getByText("This key is shown once. Store it in the client. Board cannot show it again.")).toBeVisible();

    const row = page.locator("tr, .key-card, article").filter({ hasText: label }).first();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Rotate" }).click();
    await expect(page.locator("#rotate-old-key")).toBeVisible();
    await expect(page.getByRole("button", { name: "Revoke old key" })).toBeVisible();

    page.once("dialog", (dialog) => {
      expect(dialog.message()).toMatch(/Revoke old key/);
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Revoke old key" }).click();
    await expect(page.getByText(/Old key .* revoked/)).toBeVisible();

    const listed = await jsonInSpace(origin, "/api/keys", work.id);
    const keys = (listed.body.keys as { label: string; status: string }[]) ?? [];
    expect(keys.filter((key) => key.label === label && key.status === "revoked")).toHaveLength(1);
    expect(keys.filter((key) => key.label === label && key.status === "active")).toHaveLength(1);

    const defaultKeys = await json(origin, "/api/keys");
    const defaultLabels = ((defaultKeys.body.keys as { label: string }[]) ?? []).map((key) => key.label);
    expect(defaultLabels).not.toContain(label);
  });

  test("[blocker:allowed-hosts-lockout] allowed-hosts screen shows the lockout refusal", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "allowed-hosts-lockout" });
    const origin = baseURL!;
    await signInBoard(page, origin);
    await page.goto(`${origin}/#/settings/public-url`);
    await expect(page.getByRole("heading", { name: "Public URL" })).toBeVisible();
    await expect(page.locator("#settings-public-url")).toContainText(/lock out browser sessions/);

    await page.getByLabel("Host to register").fill("board.tailnet.ts.net");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Register host" }).click();
    await expect(page.getByText("board.tailnet.ts.net")).toBeVisible();

    const refused = await page.request.get(`${origin}/api/config`, {
      headers: { host: "lockout.example" },
    });
    expect(refused.status()).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "Host not allowed.", code: "host_not_allowed" });

    await expect(page.locator("#settings-public-url")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Allowed hosts" })).toBeVisible();
    await expect(page.locator("#settings-public-url")).toContainText("board.tailnet.ts.net");
    await expect(page.locator("#settings-public-url").getByText(/Host not allowed|lockout|lock out/i)).toBeVisible();
  });
});
