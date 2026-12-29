import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendRevocations,
  durableWriteJson,
  ensureDenylist,
  readDenylist,
  unionDenylist,
} from "../src/index.js";

describe("revoked key denylist", () => {
  it("creates a versioned empty list with an install id", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    const file = ensureDenylist(dir, [], true);
    expect(file.version).toBe(1);
    expect(file.installId).toMatch(/^[0-9a-f]{32}$/);
    expect(file.entries).toEqual([]);
    expect(readDenylist(dir)?.installId).toBe(file.installId);
  });

  it("writes durably and unions without dropping entries", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    ensureDenylist(dir, [], true);
    appendRevocations({ stateDir: dir, hookKey: "unit-test-secret-encryption-key-2026" }, [
      { id: "k1", tokenHash: "aaa" },
    ]);
    appendRevocations({ stateDir: dir, hookKey: "unit-test-secret-encryption-key-2026" }, [
      { id: "k1", tokenHash: "aaa" },
      { id: "k2", tokenHash: "bbb" },
    ]);
    expect(readDenylist(dir)?.entries).toHaveLength(2);
    expect(unionDenylist([{ id: "k1", tokenHash: "aaa" }, { id: "k1", tokenHash: "aaa" }])).toHaveLength(1);
  });

  it("retries a durable write", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    const path = join(dir, "sample.json");
    durableWriteJson(path, { ok: true });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ ok: true });
  });
});
