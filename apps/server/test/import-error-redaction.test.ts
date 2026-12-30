import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient } from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

const KEYWORDS = "schema preview already not found";

describe("import errors do not echo driver text", () => {
  let instance: OpenMcpAppInstance;

  beforeAll(async () => {
    instance = await createOpenMcpApp({
      db: await createDbClient({ pgliteDataDir: "memory://" }),
      pgliteDataDir: "memory://",
      publicUrl: "http://127.0.0.1:3000",
      adminPassword: TEST_ADMIN_PASSWORD,
      hookSecret: "unit-test-secret-encryption-key-2026",
    });
  });

  afterAll(async () => {
    await instance.close();
  });

  async function post(path: string, body: unknown) {
    const res = await instance.app.request(`http://127.0.0.1:3000${path}`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { res, text, body: JSON.parse(text) as Record<string, unknown> };
  }

  it("returns a generic import failure for preview and apply when a crafted value contains leak keywords", async () => {
    const crafted = { notes: KEYWORDS };

    for (const path of ["/api/board/import?dry_run=1", "/api/board/import"]) {
      const result = await post(path, crafted);
      expect(result.text.toLowerCase()).not.toContain("schema");
      expect(result.text.toLowerCase()).not.toContain("preview");
      expect(result.text.toLowerCase()).not.toContain("already");
      expect(result.text.toLowerCase()).not.toContain("not found");
      expect(result.text).not.toContain(KEYWORDS);
      expect(result.res.status).toBe(400);
      expect(result.body.code).toBe("import_failed");
      expect(result.body.error).toBe("Import failed.");
    }
  });
});
