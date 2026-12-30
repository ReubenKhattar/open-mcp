import { describe, expect, it } from "vitest";
import { backupDownloadName } from "../src/client/lib/backup-download";

describe("backup download filename", () => {
  it("does not append a second .json suffix", () => {
    expect(backupDownloadName("2026-12-30-manual.json")).toBe("2026-12-30-manual.json");
    expect(backupDownloadName("backup-id")).toBe("backup-id.json");
    expect(backupDownloadName("")).toBe("backup.json");
  });
});
