import { describe, expect, it } from "vitest";
import { CORE_MIGRATIONS } from "@open-mcp/core";
import { NOTES_MIGRATIONS } from "../src/index.js";

describe("migration order", () => {
  it("runs core_0007_backup_catalog before notes_0013_webhook_space", () => {
    const ids = [...CORE_MIGRATIONS, ...NOTES_MIGRATIONS].map((migration) => migration.id);
    expect(ids.indexOf("core_0007_backup_catalog")).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf("notes_0013_webhook_space")).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf("core_0007_backup_catalog")).toBeLessThan(ids.indexOf("notes_0013_webhook_space"));
    expect(CORE_MIGRATIONS.at(-1)?.id).toBe("core_0007_backup_catalog");
    expect(NOTES_MIGRATIONS.findIndex((migration) => migration.id === "notes_0013_webhook_space"))
      .toBeLessThan(NOTES_MIGRATIONS.findIndex((migration) => migration.id === "notes_0014_first_run"));
    expect(NOTES_MIGRATIONS.at(-1)?.id).toBe("notes_0014_first_run");
  });
});
