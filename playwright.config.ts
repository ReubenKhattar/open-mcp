import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT || 3460);

const phoneUse = {
  browserName: "chromium" as const,
  defaultBrowserType: "chromium" as const,
  isMobile: true,
  hasTouch: true,
};

export default defineConfig({
  testDir: "./apps/server/e2e",
  timeout: 60000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 900 },
    screenshot: "off",
    trace: "off",
  },
  projects: [
    {
      name: "desktop",
      testIgnore: /(mobile-nav|mobile-standards)\.spec\.ts/,
      use: { viewport: { width: 1440, height: 900 } },
    },
    {
      name: "iphone-se",
      testMatch: /(mobile-nav|mobile-standards|journeys-v2|first-run-flow|pwa-logout|directory-remove|admin-auth|public-url|session-security|board-reset|key-rotate|security-flows|blocker-flows|pr8-ux|csp)\.spec\.ts/,
      use: {
        ...devices["iPhone SE"],
        ...phoneUse,
        viewport: { width: 375, height: 667 },
        deviceScaleFactor: 2,
      },
    },
    {
      name: "iphone-15-pro-max",
      testMatch: /(mobile-nav|mobile-standards|journeys-v2|first-run-flow|pwa-logout|directory-remove|admin-auth|public-url|session-security|board-reset|key-rotate|security-flows|blocker-flows|pr8-ux|csp)\.spec\.ts/,
      use: {
        ...devices["iPhone 14 Pro Max"],
        ...phoneUse,
        viewport: { width: 430, height: 932 },
        deviceScaleFactor: 3,
      },
    },
    {
      name: "iphone-se",
      testMatch: /versions\.spec\.ts/,
      grep: /does not adopt a remote version after the drawer's own link/,
      use: {
        ...devices["iPhone SE"],
        browserName: "chromium",
        defaultBrowserType: "chromium",
      },
    },
    {
      name: "iphone-15-pro-max",
      testMatch: /versions\.spec\.ts/,
      grep: /does not adopt a remote version after the drawer's own link/,
      use: {
        ...devices["iPhone 15 Pro Max"],
        browserName: "chromium",
        defaultBrowserType: "chromium",
      },
    },
  ],
  webServer: {
    command: "sh -c 'rm -rf \"$PGLITE_DATA_DIR\" && node dist/server/index.js'",
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 30000,
    cwd: "apps/server",
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      PGLITE_DATA_DIR: process.env.E2E_DATA_DIR || `/tmp/open-mcp-e2e-${port}`,
      OPEN_MCP_HOOK_KEY: "e2e-hook-encryption-key-2026",
      OPEN_MCP_OWNER_NAME: "Roob",
      OPEN_MCP_OWNER_HANDLE: "roob",
      OPEN_MCP_WEBHOOK_RETRY_MS: "1",
      OPEN_MCP_WEBHOOK_MAX_ATTEMPTS: "3",
      OPEN_MCP_SLA_SWEEP_MS: "0",
      ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD || "e2e-admin-password-not-a-secret",
      ADMIN_TOKEN: "",
      OPEN_MCP_INSECURE_OPEN_ADMIN: "",
    },
  },
});
