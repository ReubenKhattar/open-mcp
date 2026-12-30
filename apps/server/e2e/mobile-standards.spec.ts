import { expect, test } from "@playwright/test";
import { adminJson as json } from "./admin";
import {
  FIELD_ATTRS,
  allocatePort,
  assertInsideVisualViewport,
  assertMinFontSize,
  assertNoHorizontalOverflow,
  assertTapTarget,
  expectFieldAttrs,
  finishFreshFirstRun,
  isPhoneProject,
  openArea,
  signInBoard,
  simulateKeyboard,
  startServer,
} from "./helpers";

const ROUTES = [
  { hash: "#/work", heading: "Work" },
  { hash: "#/members", heading: "Members" },
  { hash: "#/connect", heading: "Connect" },
  { hash: "#/settings", heading: "Settings" },
  { hash: "#/first-run", heading: "First run" },
];

test.describe("Board v2 mobile standards", () => {
  test.beforeEach(async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo) && testInfo.project.name !== "desktop", "phone and desktop projects only");
    await signInBoard(page, baseURL!);
  });

  test("viewport meta leaves pinch zoom enabled", async ({ page }) => {
    const content = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(content).toBeTruthy();
    expect(content).not.toMatch(/maximum-scale/i);
    expect(content).not.toMatch(/user-scalable\s*=\s*no/i);
  });

  test("phone inputs stay at least 16px and routes do not overflow", async ({ page, baseURL }, testInfo) => {
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Overflow sample", kind: "task", body: "Visible card" }),
    });
    const recordId = (created.body.note as { id: string }).id;

    for (const route of ROUTES) {
      await page.goto(`${baseURL}/${route.hash}`);
      await expect(page.getByRole("heading", { name: route.heading }).first()).toBeVisible();
      await assertNoHorizontalOverflow(page);
      if (isPhoneProject(testInfo)) await assertMinFontSize(page);
    }

    await page.goto(`${baseURL}/#/work/record/${recordId}`);
    await expect(page.getByRole("dialog").first()).toBeVisible();
    await assertNoHorizontalOverflow(page);
    if (isPhoneProject(testInfo)) await assertMinFontSize(page);

    const members = await json(baseURL!, "/api/directory");
    const owner = (members.body.members as { id: string }[])[0];
    await page.goto(`${baseURL}/#/members/${owner.id}`);
    await expect(page.getByRole("heading", { name: "Members" }).first()).toBeVisible();
    await assertNoHorizontalOverflow(page);
    if (isPhoneProject(testInfo)) await assertMinFontSize(page);
  });

  test("login route has no overflow and 16px password field", async ({ page, baseURL }, testInfo) => {
    await page.goto(`${baseURL}/#/login`);
    if (await page.locator(".bottom-tab-bar").isVisible().catch(() => false)) {
      await page.locator(".bottom-tab-bar").getByRole("button", { name: "Settings" }).tap();
    }
    await page.getByRole("button", { name: /Sign Out|Sign out/ }).first().click();
    await expect(page.getByRole("heading", { name: /Sign In/ })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    if (isPhoneProject(testInfo)) await assertMinFontSize(page);
    await expectFieldAttrs(page.locator("#admin-password"), FIELD_ATTRS.adminPassword, "Admin password");
  });

  test("bottom bar, new record, chips, and sheet actions meet 44px tap targets", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone tap targets");
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Tap target record", kind: "task" }),
    });
    const recordId = (created.body.note as { id: string }).id;
    await page.goto(`${baseURL}/#/work`);
    await expect(page.locator(".bottom-tab-bar")).toBeVisible();

    for (const label of ["Work", "Members", "Connect", "Settings"]) {
      const tab = page.locator(".bottom-tab-bar").getByRole("button", { name: label });
      await assertTapTarget(tab, `${label} tab`);
      const box = await tab.boundingBox();
      const hit = await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return el?.closest("button")?.textContent ?? "";
      }, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
      expect(hit).toContain(label);
    }

    await assertTapTarget(page.getByRole("button", { name: /New record/i }), "New record");
    for (const chip of ["All", "Assigned to me", "Opened by me", "My groups", "Unassigned", "Queue / Handoffs", "Overdue", "Archived"]) {
      await assertTapTarget(page.getByRole("tab", { name: new RegExp(chip) }), `${chip} chip`);
    }

    await page.goto(`${baseURL}/#/work/record/${recordId}`);
    const sheet = page.getByRole("dialog").first();
    await expect(sheet).toBeVisible();
    await expect(page.locator(".sheet-actions")).toHaveCount(0);
    const actions = page.locator(".record-drawer.inline .drawer-actions");
    await assertTapTarget(actions.getByRole("button", { name: "Claim" }), "Claim");
    await assertTapTarget(actions.getByRole("button", { name: "Save" }), "Save");
    await assertTapTarget(actions.getByRole("button", { name: "Archive" }), "Archive");
    await assertTapTarget(sheet.getByRole("button", { name: "Close" }), "Close record sheet");
  });

  test("field table attributes match section 6.2", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone field attributes");
    await page.goto(`${baseURL}/#/work`);
    await expectFieldAttrs(page.getByLabel(/Search|Global search/), FIELD_ATTRS.search, "Search");

    await page.getByRole("button", { name: /New record/i }).tap();
    await expectFieldAttrs(page.locator("#new-record-title-input"), FIELD_ATTRS.recordTitle, "Record title");
    await expectFieldAttrs(page.locator("textarea").first(), FIELD_ATTRS.recordBody, "Record body");
    await expectFieldAttrs(page.locator("#new-record-due"), FIELD_ATTRS.dueDate, "Due date");
    await expectFieldAttrs(page.getByPlaceholder("comma, separated, tags"), FIELD_ATTRS.label, "Label");
    await page.getByRole("button", { name: "Close" }).click();

    await openArea(page, "Members");
    const addMember = page.getByRole("button", { name: "Add member" }).first();
    if (await addMember.isVisible().catch(() => false) && !(await page.locator("#directory-name").isVisible().catch(() => false))) {
      await addMember.click();
    }
    await expectFieldAttrs(page.locator("#directory-name"), FIELD_ATTRS.memberName, "Member name");
    await expectFieldAttrs(page.locator("#directory-handle"), FIELD_ATTRS.handle, "Handle");
    await expectFieldAttrs(page.locator("#directory-role"), FIELD_ATTRS.role, "Role");
    await expectFieldAttrs(page.locator("#directory-webhook").or(page.getByPlaceholder("https://example.com/hooks/agent")).first(), FIELD_ATTRS.webhookUrl, "Webhook URL");
    const bearer = page.getByLabel(/Bearer secret/);
    if (await bearer.isVisible().catch(() => false)) {
      await expectFieldAttrs(bearer, FIELD_ATTRS.bearerSecret, "Bearer secret");
    } else {
      await expectFieldAttrs(page.locator("input[type='password']").first(), FIELD_ATTRS.bearerSecret, "Bearer secret");
    }
    const hmac = page.getByLabel(/HMAC/);
    if (await hmac.isVisible().catch(() => false)) {
      await expectFieldAttrs(hmac, FIELD_ATTRS.hmacSecret, "HMAC secret");
    } else if (await page.locator("input[type='password']").nth(1).isVisible().catch(() => false)) {
      await expectFieldAttrs(page.locator("input[type='password']").nth(1), FIELD_ATTRS.hmacSecret, "HMAC secret");
    } else {
      throw new Error("HMAC secret field is missing");
    }

    await openArea(page, "Connect");
    await expectFieldAttrs(page.locator("#key-label"), FIELD_ATTRS.keyLabel, "Key label");
    const keyNote = page.getByLabel("Note").or(page.getByPlaceholder("Where this key is used"));
    await expectFieldAttrs(keyNote.first(), FIELD_ATTRS.keyNote, "Key note");

    await page.goto(`${baseURL}/#/settings/public-url`);
    await expectFieldAttrs(page.locator("#public-url").or(page.getByLabel(/Public URL/i)).first(), FIELD_ATTRS.publicUrl, "Public URL");
    await page.goto(`${baseURL}/#/settings/security`);
    await expectFieldAttrs(page.locator("#new-password").or(page.getByLabel(/New admin password|New password/i)).first(), FIELD_ATTRS.newAdminPassword, "New admin password");
    await expectFieldAttrs(page.locator("#confirm-password").or(page.getByLabel(/Confirm/i)).first(), FIELD_ATTRS.confirmAdminPassword, "Confirm admin password");
    await page.goto(`${baseURL}/#/settings/danger`);
    await expectFieldAttrs(page.locator("#reset-confirm"), FIELD_ATTRS.resetConfirm, "Reset confirm");
  });

  test("simulated keyboard keeps the focused field and submit visible", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone keyboard");
    await page.goto(`${baseURL}/#/work`);
    await page.getByRole("button", { name: /New record/i }).tap();
    const title = page.locator("#new-record-title-input");
    await title.tap();
    await simulateKeyboard(page, 400);
    await assertInsideVisualViewport(page, title, "focused title");
    await assertInsideVisualViewport(page, page.getByRole("button", { name: "Create Record" }), "submit");
  });

  test("safe-area insets and 100dvh layout are used", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone safe area");
    await page.goto(`${baseURL}/#/work`);
    const usage = await page.evaluate(() => {
      const frame = document.querySelector(".phone-frame, .app-frame");
      const header = document.querySelector(".phone-header");
      const bar = document.querySelector(".bottom-tab-bar");
      const sheets = getComputedStyle(document.documentElement).getPropertyValue("--unused");
      const css = [...document.styleSheets].flatMap((sheet) => {
        try {
          return [...sheet.cssRules].map((rule) => rule.cssText);
        } catch {
          return [];
        }
      }).join("\n");
      return {
        frameHeight: frame ? getComputedStyle(frame).height : "",
        headerPad: header ? getComputedStyle(header).paddingTop : "",
        barPad: bar ? getComputedStyle(bar).paddingBottom : "",
        usesDvh: /100dvh/.test(css),
        usesSafeArea: /safe-area-inset/.test(css),
        sheets,
      };
    });
    expect(usage.usesDvh).toBe(true);
    expect(usage.usesSafeArea).toBe(true);
    expect(usage.frameHeight === "100dvh" || usage.usesDvh).toBe(true);
  });

  test("reduced motion removes sheet slide", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone reduced motion");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Reduced motion record", kind: "task" }),
    });
    await page.goto(`${baseURL}/#/work/record/${(created.body.note as { id: string }).id}`);
    const sheet = page.locator(".sheet-panel");
    await expect(sheet).toBeVisible();
    const motion = await sheet.evaluate((el) => {
      const style = getComputedStyle(el);
      return { transition: style.transitionDuration, animation: style.animationDuration };
    });
    expect(motion.transition === "0s" || motion.transition === "0s, 0s" || motion.animation === "0s").toBeTruthy();
  });

  test("record sheet has a grabber, swipe dismiss, and keyboard resize", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone sheets");
    const created = await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Sheet gesture record", kind: "task" }),
    });
    await page.goto(`${baseURL}/#/work/record/${(created.body.note as { id: string }).id}`);
    const sheet = page.locator(".sheet-panel");
    await expect(sheet).toBeVisible();
    await expect(page.locator(".sheet-grabber")).toBeVisible();

    await simulateKeyboard(page, 400);
    const height = await sheet.evaluate((el) => el.getBoundingClientRect().height);
    expect(height).toBeLessThanOrEqual(401);

    await sheet.evaluate((panel) => {
      const start = new Touch({ identifier: 1, target: panel, clientX: 40, clientY: 24 });
      const end = new Touch({ identifier: 1, target: panel, clientX: 40, clientY: 140 });
      panel.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [start], changedTouches: [start] }));
      panel.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [end] }));
    });
    await expect(page.locator(".sheet-panel")).toHaveCount(0);
  });

  test("phone bulk select shows checkboxes and a sticky bulk bar", async ({ page, baseURL }, testInfo) => {
    test.skip(!isPhoneProject(testInfo), "phone bulk select");
    const title = `Bulk phone record ${testInfo.project.name}`;
    await json(baseURL!, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title, kind: "task" }),
    });
    await page.goto(`${baseURL}/#/work`);
    await page.getByRole("button", { name: "Select" }).tap();
    await page.getByLabel(`Select ${title}`).check();
    const bar = page.getByRole("region", { name: "Bulk actions" });
    await expect(bar).toBeVisible();
    await expect(bar.getByText(/1 selected/)).toBeVisible();
    await assertTapTarget(bar.getByRole("button", { name: "Archive" }), "Bulk archive");
    const barBox = await bar.boundingBox();
    const tabBox = await page.locator(".bottom-tab-bar").boundingBox();
    expect(barBox && tabBox).toBeTruthy();
    expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(tabBox!.y + 1);
  });
});

test("insecure banner stays compact on a phone and offers a 44px password button", async ({ page }, testInfo) => {
  test.skip(!isPhoneProject(testInfo), "phone insecure banner");
  const port = await allocatePort();
  const server = await startServer(port, { OPEN_MCP_INSECURE_OPEN_ADMIN: "1", ADMIN_PASSWORD: "" });
  try {
    await page.goto(`http://127.0.0.1:${port}/#/work`);
    await finishFreshFirstRun(page);
    const banner = page.locator(".insecure-admin-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Admin is open without a password.");
    const button = banner.getByRole("button", { name: /Set admin password|How to set a password/ });
    await assertTapTarget(button, "Set admin password");
    await assertNoHorizontalOverflow(page);
    const firstCard = page.locator(".record-card, .empty-state").first();
    if (await firstCard.isVisible()) {
      const bannerBox = await banner.boundingBox();
      const cardBox = await firstCard.boundingBox();
      expect(bannerBox && cardBox).toBeTruthy();
      expect(bannerBox!.y + bannerBox!.height).toBeLessThanOrEqual(cardBox!.y + 1);
    }
  } finally {
    server.kill("SIGTERM");
  }
});
