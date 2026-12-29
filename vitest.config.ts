import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "scripts/**/*.test.mjs"],
    testTimeout: 30000,
    env: {
      OPEN_MCP_HOOK_KEY: "unit-test-secret-encryption-key-2026",
    },
  },
});
