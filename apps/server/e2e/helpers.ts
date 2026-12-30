import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { signInUi } from "./admin";

export const PHONE_PROJECTS = new Set(["iphone-se", "iphone-15-pro-max"]);

export const FIELD_ATTRS = {
  adminPassword: {
    type: "password",
    inputmode: "text",
    enterkeyhint: "go",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "current-password",
  },
  memberName: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "words",
    autocorrect: "on",
    spellcheck: "true",
    autocomplete: "name",
  },
  handle: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "username",
  },
  role: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "words",
    autocorrect: "on",
    spellcheck: "true",
    autocomplete: "organization-title",
  },
  webhookUrl: {
    type: "url",
    inputmode: "url",
    enterkeyhint: "next",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "url",
  },
  publicUrl: {
    type: "url",
    inputmode: "url",
    enterkeyhint: "done",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "url",
  },
  bearerSecret: {
    type: "password",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
  hmacSecret: {
    type: "password",
    inputmode: "text",
    enterkeyhint: "done",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
  keyLabel: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
  keyNote: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "done",
    autocapitalize: "sentences",
    autocorrect: "on",
    spellcheck: "true",
    autocomplete: "off",
  },
  recordTitle: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "sentences",
    autocorrect: "on",
    spellcheck: "true",
    autocomplete: "off",
  },
  recordBody: {
    tag: "textarea",
    inputmode: "text",
    enterkeyhint: "enter",
    autocapitalize: "sentences",
    autocorrect: "on",
    spellcheck: "true",
    autocomplete: "off",
  },
  search: {
    type: "search",
    inputmode: "search",
    enterkeyhint: "search",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
  label: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "done",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
  dueDate: {
    type: "datetime-local",
    inputmode: "none",
    enterkeyhint: "done",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
  newAdminPassword: {
    type: "password",
    inputmode: "text",
    enterkeyhint: "next",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "new-password",
  },
  confirmAdminPassword: {
    type: "password",
    inputmode: "text",
    enterkeyhint: "done",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "new-password",
  },
  resetConfirm: {
    type: "text",
    inputmode: "text",
    enterkeyhint: "done",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    autocomplete: "off",
  },
} as const;

export function isPhoneProject(testInfo: TestInfo): boolean {
  return PHONE_PROJECTS.has(testInfo.project.name);
}

export function screenshotDir(): string {
  return process.env.E2E_SCREENSHOT_DIR?.trim() || join(process.cwd(), "test-results", "screenshots");
}

export function screenshotPath(name: string): string {
  const dir = screenshotDir();
  mkdirSync(dir, { recursive: true });
  return join(dir, name);
}

export async function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

export async function signInWithPassword(page: Page, origin: string, password: string) {
  await page.goto(origin);
  await page.getByLabel("Admin Password").fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.locator(".app-frame").waitFor();
  if (await page.getByRole("heading", { name: "First run" }).isVisible().catch(() => false)) {
    const skip = page.getByRole("button", { name: "Skip" });
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
  }
}

export async function contrastRatio(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const parse = (color: string): [number, number, number] => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return [0, 0, 0];
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    };
    const channel = (value: number) => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]: [number, number, number]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const style = getComputedStyle(el);
    const fg = luminance(parse(style.color));
    let node: Element | null = el;
    let bg: [number, number, number] = [255, 255, 255];
    while (node) {
      const color = getComputedStyle(node).backgroundColor;
      if (color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") {
        bg = parse(color);
        break;
      }
      node = node.parentElement;
    }
    const light = Math.max(fg, luminance(bg));
    const dark = Math.min(fg, luminance(bg));
    return (light + 0.05) / (dark + 0.05);
  });
}

export function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
}

export async function hitTargetLabel(page: Page, locator: Locator): Promise<string> {
  const box = await locator.boundingBox();
  expect(box, "hit target box").toBeTruthy();
  return page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("button, a, [role='button']")?.textContent?.trim() ?? el?.textContent?.trim() ?? "";
  }, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
}

export async function waitForHealth(url: string) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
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

export async function startServer(port: number, env: Record<string, string> = {}): Promise<ChildProcess> {
  const dataDir = env.PGLITE_DATA_DIR || `/tmp/open-mcp-e2e-pr8-${port}`;
  if (env.OPEN_MCP_E2E_KEEP_DATA !== "1") {
    rmSync(dataDir, { recursive: true, force: true });
    mkdirSync(dataDir, { recursive: true });
  }
  const child = spawn("node", ["dist/server/index.js"], {
    cwd: "apps/server",
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PGLITE_DATA_DIR: dataDir,
      OPEN_MCP_HOOK_KEY: "e2e-hook-encryption-key-2026",
      OPEN_MCP_SLA_SWEEP_MS: "0",
      OPEN_MCP_WEBHOOK_RETRY_MS: "1",
      ADMIN_PASSWORD: "",
      ADMIN_TOKEN: "",
      ...env,
    },
    stdio: "ignore",
  });
  await waitForHealth(`http://127.0.0.1:${port}`);
  return child;
}

export async function signInBoard(page: Page, baseURL: string) {
  await signInUi(page, baseURL);
}

export async function finishFreshFirstRun(page: Page, password = "fresh-install-password") {
  await expect(page.getByRole("heading", { name: /First run|Work/ }).first()).toBeVisible();
  if (!(await page.getByRole("heading", { name: "First run" }).isVisible().catch(() => false))) return;
  const passwordField = page.getByLabel("New admin password");
  const skip = page.getByRole("button", { name: "Skip" });
  await expect(passwordField.or(skip)).toBeVisible();
  if (await passwordField.isVisible().catch(() => false)) {
    await passwordField.fill(password);
    await page.getByLabel("Confirm admin password").fill(password);
    await page.getByLabel(/OPEN_MCP_HOOK_KEY/).check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await expect(skip).toBeVisible();
  await skip.click();
  await expect(page.getByRole("heading", { name: "Work" }).first()).toBeVisible();
  await expect(page.locator(".bottom-tab-bar, .desktop-sidebar").first()).toBeVisible();
}

export async function openArea(page: Page, area: "Work" | "Members" | "Connect" | "Settings") {
  const phoneTab = page.locator(".bottom-tab-bar").getByRole("button", { name: area });
  if (await phoneTab.isVisible().catch(() => false)) {
    await phoneTab.tap();
  } else {
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: area }).click();
  }
  await expect(page.getByRole("heading", { name: area, exact: true }).first()).toBeVisible();
}

export async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth, `horizontal overflow ${overflow.scrollWidth} > ${overflow.clientWidth}`).toBeLessThanOrEqual(overflow.clientWidth);
}

export async function assertMinFontSize(page: Page) {
  const small = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll("input, select, textarea")].filter((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
    });
    return nodes
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: (el as HTMLElement).id,
        name: el.getAttribute("aria-label") || el.getAttribute("name") || "",
        size: Number.parseFloat(getComputedStyle(el).fontSize),
      }))
      .filter((item) => item.size < 16);
  });
  expect(small, JSON.stringify(small)).toEqual([]);
}

export async function assertTapTarget(locator: Locator, label: string) {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} bounding box`).toBeTruthy();
  expect(box!.width, `${label} width`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label} height`).toBeGreaterThanOrEqual(44);
}

export async function fieldAttributes(locator: Locator) {
  return locator.evaluate((el) => ({
    tag: el.tagName.toLowerCase(),
    type: el.getAttribute("type") || (el instanceof HTMLTextAreaElement ? "textarea" : el instanceof HTMLSelectElement ? "select" : "text"),
    inputmode: el.getAttribute("inputmode"),
    enterkeyhint: el.getAttribute("enterkeyhint"),
    autocapitalize: el.getAttribute("autocapitalize"),
    autocorrect: el.getAttribute("autocorrect"),
    spellcheck: el.getAttribute("spellcheck"),
    autocomplete: el.getAttribute("autocomplete"),
  }));
}

export async function expectFieldAttrs(
  locator: Locator,
  expected: Record<string, string | undefined>,
  label: string,
) {
  await expect(locator, label).toBeVisible();
  const actual = await fieldAttributes(locator);
  if (expected.tag) expect(actual.tag, `${label} tag`).toBe(expected.tag);
  if (expected.type && expected.type !== "textarea") expect(actual.type, `${label} type`).toBe(expected.type);
  expect(actual.inputmode, `${label} inputmode`).toBe(expected.inputmode);
  expect(actual.enterkeyhint, `${label} enterkeyhint`).toBe(expected.enterkeyhint);
  expect(actual.autocapitalize, `${label} autocapitalize`).toBe(expected.autocapitalize);
  expect(actual.autocorrect, `${label} autocorrect`).toBe(expected.autocorrect);
  expect(actual.spellcheck, `${label} spellcheck`).toBe(expected.spellcheck);
  expect(actual.autocomplete, `${label} autocomplete`).toBe(expected.autocomplete);
}

export async function simulateKeyboard(page: Page, height = 400) {
  await page.evaluate((nextHeight) => {
    const viewport = window.visualViewport;
    if (!viewport) throw new Error("visualViewport is missing");
    Object.defineProperty(viewport, "height", { configurable: true, get: () => nextHeight });
    viewport.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
  }, height);
}

export async function assertInsideVisualViewport(page: Page, locator: Locator, label: string) {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} box`).toBeTruthy();
  const viewport = await page.evaluate(() => ({
    height: window.visualViewport?.height ?? window.innerHeight,
    offsetTop: window.visualViewport?.offsetTop ?? 0,
  }));
  expect(box!.y, `${label} top`).toBeGreaterThanOrEqual(viewport.offsetTop - 1);
  expect(box!.y + box!.height, `${label} bottom`).toBeLessThanOrEqual(viewport.offsetTop + viewport.height + 1);
}
