import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT || 3460);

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
      testIgnore: /(mobile-nav|mobile-pwa)\.spec\.ts/,
      use: { viewport: { width: 1440, height: 900 } },
    },
    {
      name: "iphone",
      testMatch: /(mobile-nav|directory-remove)\.spec\.ts/,
      use: {
        ...devices["iPhone 13"],
        browserName: "chromium",
        defaultBrowserType: "chromium",
      },
    },
    {
      name: "iphone-se",
      testMatch: /mobile-pwa\.spec\.ts/,
      use: {
        browserName: "chromium",
        viewport: { width: 375, height: 667 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "iphone-15-pro-max",
      testMatch: /mobile-pwa\.spec\.ts/,
      use: {
        browserName: "chromium",
        viewport: { width: 430, height: 932 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: "node dist/server/index.js",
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
