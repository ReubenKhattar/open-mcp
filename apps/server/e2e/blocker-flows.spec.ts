import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { adminJson as json } from "./admin";
import {
  allocatePort,
  assertNoHorizontalOverflow,
  assertTapTarget,
  boxesOverlap,
  contrastRatio,
  finishFreshFirstRun,
  hitTargetLabel,
  isPhoneProject,
  openArea,
  signInBoard,
  startServer,
} from "./helpers";

test.describe("Board v2 blocker flows", () => {
  test("[blocker:first-run-e2e] first run creates a real key and shows it once", async ({ page }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "first-run-e2e" });
    const port = await allocatePort();
    const server = await startServer(port, {
      OPEN_MCP_INSECURE_OPEN_ADMIN: "1",
      ADMIN_PASSWORD: "",
      OPEN_MCP_OWNER_NAME: "Roob",
      OPEN_MCP_OWNER_HANDLE: "roob",
    });
    const origin = `http://127.0.0.1:${port}`;
    try {
      await page.goto(origin);
      await expect(page.getByRole("heading", { name: "First run" })).toBeVisible();
      await page.getByLabel("New admin password").fill("fresh-install-password");
      await page.getByLabel("Confirm admin password").fill("fresh-install-password");
      await page.getByLabel(/OPEN_MCP_HOOK_KEY/).check();
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText("Owner, timezone, and Spaces")).toBeVisible();
      await page.getByLabel("Owner name").fill("Roob");
      await page.getByLabel("Space name").fill("Personal");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: /already have a client|just need a key/i }).click();
      await page.getByLabel("Key label").fill(`first-run-${testInfo.project.name}`);
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText("This key is shown once. Store it in the client. Board cannot show it again.")).toBeVisible();
      const secret = (await page.locator("pre, code").filter({ hasText: /^omcp_/ }).first().innerText()).trim();
      expect(secret.startsWith("omcp_")).toBe(true);
      await page.getByRole("button", { name: /Done|Continue/ }).click();
      await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
      await page.reload();
      await expect(page.getByText(secret)).toHaveCount(0);
    } finally {
      server.kill("SIGTERM");
    }
  });

  test("[blocker:bulk-long-press] long-press enters bulk select and apply archives the record", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "bulk-long-press" });
    test.skip(!isPhoneProject(testInfo), "phone long-press bulk");
    await signInBoard(page, baseURL!);
    const title = `Long press ${testInfo.project.name} ${Date.now()}`;
    await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title, kind: "task", body: "bulk me" }),
    });
    await page.goto(`${baseURL}/#/work`);
    const card = page.locator(".record-card").filter({ hasText: title });
    await expect(card).toBeVisible();
    const box = await card.boundingBox();
    expect(box).toBeTruthy();
    await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await card.dispatchEvent("pointerdown");
    await page.waitForTimeout(650);
    await card.dispatchEvent("pointerup");
    const bar = page.getByRole("region", { name: "Bulk actions" });
    await expect(bar).toBeVisible();
    await expect(page.getByLabel(`Select ${title}`)).toBeChecked();
    await bar.getByRole("button", { name: "Archive" }).tap();
    await expect(page.getByText(title)).toHaveCount(0);
  });

  test("[blocker:export-download] export downloads a real file and sends the Space header", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "export-download" });
    await signInBoard(page, baseURL!);
    const title = `Export ${Date.now()}`;
    await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title, kind: "task", body: "export me" }),
    });
    await page.goto(`${baseURL}/#/settings/danger`);
    const exportRequest = page.waitForRequest((req) => req.url().includes("/api/board/export"));
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export" }).click();
    const request = await exportRequest;
    expect(request.headers()["x-open-mcp-space"]).toBeTruthy();
    const download = await downloadPromise;
    const file = join(mkdtempSync(join(tmpdir(), "board-export-")), download.suggestedFilename() || "board-export.json");
    await download.saveAs(file);
    const payload = JSON.parse(readFileSync(file, "utf8")) as { notes?: { title: string; spaceId?: string; spaceSlug?: string }[] };
    const note = (payload.notes ?? []).find((item) => item.title === title);
    expect(note).toBeTruthy();
    expect(note?.spaceId || note?.spaceSlug).toBeTruthy();
  });

  test("[blocker:import-preview] import preview then apply writes the records", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "import-preview" });
    await signInBoard(page, baseURL!);
    const title = `Import ${Date.now()}`;
    const file = join(mkdtempSync(join(tmpdir(), "board-import-")), "import.json");
    writeFileSync(file, JSON.stringify({ notes: [{ title, kind: "task", body: "imported" }] }));
    await page.goto(`${baseURL}/#/settings/danger`);
    await page.locator("#settings-danger input[type=file]").setInputFiles(file);
    await expect(page.getByText(/preview|dry run|will (create|import)/i)).toBeVisible();
    await expect(page.getByText(title)).toBeVisible();
    await page.getByRole("button", { name: /Apply|Import/ }).click();
    await page.goto(`${baseURL}/#/work`);
    await expect(page.getByText(title)).toBeVisible();
  });

  test("[blocker:work-reset] Space reset while in Work resets Work, not Default", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "work-reset" });
    await signInBoard(page, baseURL!);
    const stamp = `${testInfo.project.name}-${Date.now()}`;
    const created = await json(baseURL!, "/api/spaces", {
      method: "POST",
      body: JSON.stringify({ name: `Work ${stamp}`, slug: `work-reset-${stamp}` }),
    });
    expect(created.res.ok).toBeTruthy();
    const work = created.body.space as { id: string; name: string };
    const defaultTitle = `Default stays ${stamp}`;
    const workTitle = `Work reset ${stamp}`;
    await json(baseURL!, "/api/board", { method: "POST", body: JSON.stringify({ title: defaultTitle, kind: "task" }) });
    await json(baseURL!, "/api/board", {
      method: "POST",
      headers: { "X-Open-MCP-Space": work.id },
      body: JSON.stringify({ title: workTitle, kind: "task" }),
    });
    await page.reload();
    if (isPhoneProject(testInfo)) {
      await page.locator("button.space-switcher").tap();
      await page.getByRole("button", { name: work.name, exact: true }).click();
    } else {
      await page.getByLabel("Space").selectOption({ label: work.name });
    }
    await page.goto(`${baseURL}/#/settings/danger`);
    await expect(page.locator("#settings-danger")).toContainText(work.name);
    await page.locator("#reset-confirm").fill(work.name);
    await page.locator("#settings-danger").getByRole("button", { name: "Reset" }).click();
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
    const workList = await json(baseURL!, "/api/board", { headers: { "X-Open-MCP-Space": work.id } });
    expect(((workList.body.notes as { title: string }[]) ?? []).some((note) => note.title === workTitle)).toBeFalsy();
    const defaultList = await json(baseURL!, "/api/board");
    expect(((defaultList.body.notes as { title: string }[]) ?? []).some((note) => note.title === defaultTitle)).toBeTruthy();
  });

  test("[blocker:backup-restore] backup restore shows a preview and asks for confirm", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "backup-restore" });
    await signInBoard(page, baseURL!);
    const title = `Backup ${Date.now()}`;
    await json(baseURL!, "/api/board", { method: "POST", body: JSON.stringify({ title, kind: "task" }) });
    await page.goto(`${baseURL}/#/settings/backups`);
    await page.getByRole("button", { name: "Back up now" }).click();
    await expect(page.locator("#settings-backups table, #settings-backups .backup-row").first()).toBeVisible();
    await page.getByRole("button", { name: "Restore" }).first().click();
    await expect(page.getByText(/preview|will restore|confirm/i)).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    const confirm = page.getByRole("button", { name: /Confirm restore|Restore/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await page.goto(`${baseURL}/#/work`);
    await expect(page.getByText(title)).toBeVisible();
  });

  test("[blocker:audit-paging] audit paging appends the next page", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "audit-paging" });
    await signInBoard(page, baseURL!);
    for (let i = 0; i < 55; i += 1) {
      await json(baseURL!, "/api/board", {
        method: "POST",
        body: JSON.stringify({ title: `Audit seed ${Date.now()}-${i}`, kind: "task" }),
      });
    }
    await page.goto(`${baseURL}/#/settings/audit`);
    await expect(page.locator("#settings-audit")).toBeVisible();
    const firstCount = await page.locator("#settings-audit tbody tr").count();
    expect(firstCount).toBeGreaterThan(0);
    const more = page.getByRole("button", { name: /Load more|Next|More/ });
    await expect(more).toBeVisible();
    await more.click();
    await expect.poll(async () => page.locator("#settings-audit tbody tr").count()).toBeGreaterThan(firstCount);
  });

  test("[blocker:chip-contrast] chips meet 4.5:1 contrast and do not overlap", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "chip-contrast" });
    await signInBoard(page, baseURL!);
    await page.goto(`${baseURL}/#/work`);
    const chips = page.locator(".view-chip");
    await expect(chips.first()).toBeVisible();
    const count = await chips.count();
    const boxes = [];
    for (let i = 0; i < count; i += 1) {
      const chip = chips.nth(i);
      const ratio = await contrastRatio(chip);
      expect(ratio, `chip ${i} contrast`).toBeGreaterThanOrEqual(4.5);
      const box = await chip.boundingBox();
      expect(box).toBeTruthy();
      boxes.push(box!);
      if (isPhoneProject(testInfo)) await assertTapTarget(chip, `chip ${i}`);
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i]!, boxes[j]!), `chips ${i} and ${j} overlap`).toBeFalsy();
      }
    }
  });

  test("[blocker:sheet-save] record sheet has one action row and Save is tappable", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "sheet-save" });
    test.skip(!isPhoneProject(testInfo), "phone record sheet");
    await signInBoard(page, baseURL!);
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Sheet save ${Date.now()}`, kind: "task", body: "before" }),
    });
    const id = (created.body.note as { id: string }).id;
    await page.goto(`${baseURL}/#/work/record/${id}`);
    const sheet = page.getByRole("dialog").first();
    await expect(sheet).toBeVisible();
    await expect(page.locator(".sheet-actions")).toHaveCount(1);
    await expect(page.locator(".drawer-actions")).toHaveCount(0);
    await sheet.getByRole("button", { name: "Edit" }).click();
    await sheet.locator("textarea").first().fill("saved from sheet");
    const save = page.locator(".sheet-actions").getByRole("button", { name: "Save" });
    await assertTapTarget(save, "Sheet Save");
    expect(await hitTargetLabel(page, save)).toMatch(/Save/);
    await save.tap();
    await expect(sheet.getByText("saved from sheet")).toBeVisible();
  });

  test("[blocker:dirty-close] closing a dirty record asks before discarding", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "dirty-close" });
    await signInBoard(page, baseURL!);
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: `Dirty ${Date.now()}`, kind: "task", body: "original" }),
    });
    await page.goto(`${baseURL}/#/work/record/${(created.body.note as { id: string }).id}`);
    const dialog = page.getByRole("dialog").first();
    await dialog.getByRole("button", { name: "Edit" }).click();
    await dialog.locator("textarea").first().fill("unsaved edit");
    let prompted = false;
    page.once("dialog", (event) => {
      prompted = true;
      expect(event.message()).toMatch(/unsaved|discard/i);
      void event.dismiss();
    });
    if (isPhoneProject(testInfo)) {
      const close = page.getByRole("button", { name: "Close record" });
      await expect(close).toBeVisible();
      await close.tap({ timeout: 5000 });
    } else {
      await page.locator(".record-drawer, [role=dialog]").getByRole("button", { name: /Close|×/ }).first().click({ timeout: 5000 });
    }
    expect(prompted, "dirty close should ask before discarding").toBeTruthy();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("textarea").first()).toHaveValue("unsaved edit");
  });

  test("[blocker:phone-filters] phone Work filters narrow the card list", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "phone-filters" });
    test.skip(!isPhoneProject(testInfo), "phone Work filters");
    await signInBoard(page, baseURL!);
    const stamp = Date.now();
    await json(baseURL!, "/api/board", { method: "POST", body: JSON.stringify({ title: `Filter keep ${stamp}`, kind: "task", tags: ["keep-me"] }) });
    await json(baseURL!, "/api/board", { method: "POST", body: JSON.stringify({ title: `Filter drop ${stamp}`, kind: "note" }) });
    await page.goto(`${baseURL}/#/work`);
    const filters = page.getByRole("button", { name: /Filter|Filters|Manage/ });
    await expect(filters.first()).toBeVisible();
    await filters.first().tap();
    const kind = page.getByLabel(/Kind|Type/);
    await expect(kind).toBeVisible();
    await kind.selectOption("task");
    await expect(page.getByText(`Filter keep ${stamp}`)).toBeVisible();
    await expect(page.getByText(`Filter drop ${stamp}`)).toHaveCount(0);
  });

  test("[blocker:members-route] Members v2 opens a member by route id", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "members-route" });
    await signInBoard(page, baseURL!);
    const handle = `route-${testInfo.project.name}-${Date.now()}`;
    const created = await json(baseURL!, "/api/directory", {
      method: "POST",
      body: JSON.stringify({ name: `Route ${handle}`, handle, kind: "bot", role: "Review" }),
    });
    const id = (created.body.member as { id: string }).id;
    await page.goto(`${baseURL}/#/members/${id}`);
    await expect(page.getByRole("heading", { name: "Members" }).first()).toBeVisible();
    await expect(page.locator(".member-detail")).toBeVisible();
    await expect(page.getByRole("heading", { name: /Identity/ })).toBeVisible();
    await expect(page.getByLabel("Name")).toHaveValue(`Route ${handle}`);
    await expect(page.getByLabel("Handle")).toHaveValue(handle);
  });

  test("[blocker:connect-cards] Connect uses cards and does not overflow", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "connect-cards" });
    await signInBoard(page, baseURL!);
    await openArea(page, "Connect");
    await json(baseURL!, "/api/keys", { method: "POST", body: JSON.stringify({ label: `card-${Date.now()}` }) });
    await page.reload();
    await openArea(page, "Connect");
    if (isPhoneProject(testInfo)) {
      await expect(page.locator(".key-card, .connect-card").first()).toBeVisible();
      await expect(page.locator("table.data-table")).toHaveCount(0);
    }
    await assertNoHorizontalOverflow(page);
  });

  test("[blocker:dark-contrast] dark-theme buttons meet 4.5:1 contrast", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "dark-contrast" });
    await signInBoard(page, baseURL!);
    await page.evaluate(() => {
      localStorage.setItem("open-mcp-theme", "dark");
      document.documentElement.dataset.theme = "dark";
      document.documentElement.classList.add("dark");
    });
    await page.goto(`${baseURL}/#/settings`);
    const buttons = page.locator("button:visible");
    const count = Math.min(await buttons.count(), 8);
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      const button = buttons.nth(i);
      if (!(await button.isVisible())) continue;
      const ratio = await contrastRatio(button);
      expect(ratio, `dark button ${i}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("[blocker:settings-scroll] #/settings/:section scrolls that section into view", async ({ page, baseURL }) => {
    test.info().annotations.push({ type: "blocker", description: "settings-scroll" });
    await signInBoard(page, baseURL!);
    await page.goto(`${baseURL}/#/settings/danger`);
    const danger = page.locator("#settings-danger");
    await expect(danger).toBeVisible();
    const box = await danger.boundingBox();
    expect(box).toBeTruthy();
    const viewport = page.viewportSize();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeLessThan(viewport!.height);
  });

  test("[blocker:pull-refresh] pull-to-refresh reloads Work where the gesture exists", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "pull-refresh" });
    test.skip(!isPhoneProject(testInfo), "phone pull-to-refresh");
    await signInBoard(page, baseURL!);
    await page.goto(`${baseURL}/#/work`);
    const title = `Pulled ${Date.now()}`;
    await json(baseURL!, "/api/board", { method: "POST", body: JSON.stringify({ title, kind: "task" }) });
    await expect(page.locator(".pull-to-refresh, [data-pull-refresh], .pull-refresh")).toHaveCount(1);
    await page.evaluate(() => {
      const target = document.querySelector(".work-screen") ?? document.body;
      const start = new Touch({ identifier: 1, target, clientX: 40, clientY: 80 });
      const move = new Touch({ identifier: 1, target, clientX: 40, clientY: 220 });
      target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [start], changedTouches: [start] }));
      target.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [move], changedTouches: [move] }));
      target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [move] }));
    });
    await expect(page.getByText(title)).toBeVisible();
  });

  test("[blocker:tap-targets] primary phone controls stay at least 44px", async ({ page, baseURL }, testInfo) => {
    test.info().annotations.push({ type: "blocker", description: "tap-targets" });
    test.skip(!isPhoneProject(testInfo), "phone tap targets");
    await signInBoard(page, baseURL!);
    await page.goto(`${baseURL}/#/work`);
    for (const label of ["Work", "Members", "Connect", "Settings"]) {
      await assertTapTarget(page.locator(".bottom-tab-bar").getByRole("button", { name: label }), `${label} tab`);
    }
    await assertTapTarget(page.getByRole("button", { name: /New record/i }), "New record");
    await page.getByRole("button", { name: "Select" }).tap();
    await assertTapTarget(page.getByRole("button", { name: "Select" }).or(page.getByRole("button", { name: "Cancel" })), "Select");
  });
});

test("[blocker:fresh-skip-still-works] unfinished first-run skip path still reaches Work", async ({ page }, testInfo) => {
  test.info().annotations.push({ type: "blocker", description: "fresh-skip-still-works" });
  const port = await allocatePort();
  const server = await startServer(port, { OPEN_MCP_INSECURE_OPEN_ADMIN: "1", ADMIN_PASSWORD: "" });
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await finishFreshFirstRun(page);
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
  } finally {
    server.kill("SIGTERM");
  }
  expect(testInfo.project.name).toBeTruthy();
});
