import { mkdtempSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendRevocations,
  denylistMirrorWarning,
  durableWriteJson,
  ensureDenylist,
  flushMirrorQueue,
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

  it("refuses an unreadable denylist instead of minting a new install id", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    writeFileSync(join(dir, "revoked-keys.json"), "{broken");
    expect(() => readDenylist(dir)).toThrow("unreadable");
    expect(() => ensureDenylist(dir, [], false)).toThrow("unreadable");
  });

  it("writes denylist files with owner-only permissions", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    const file = ensureDenylist(dir, [], true);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "revoked-keys.json")).mode & 0o777).toBe(0o600);
    }
    expect(file.installId).toHaveLength(32);
  });

  it("retries EPERM and EBUSY rename failures", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    const path = join(dir, "retry.json");
    let attempts = 0;
    durableWriteJson(path, { retried: true }, {
      renameSync: (from, to) => {
        attempts += 1;
        if (attempts < 3) {
          const err = new Error("busy") as NodeJS.ErrnoException;
          err.code = attempts === 1 ? "EPERM" : "EBUSY";
          throw err;
        }
        renameSync(from, to);
      },
    });
    expect(attempts).toBe(3);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ retried: true });
  });

  it("clears a stale mirror warning after a later successful sync", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    const blocked = join(dir, "not-a-mirror-dir");
    writeFileSync(blocked, "nope");
    ensureDenylist(dir, [], true);
    writeFileSync(join(dir, "denylist-mirror-queue.json"), `${JSON.stringify({ pending: true })}\n`);
    flushMirrorQueue({
      stateDir: dir,
      hookKey: "unit-test-secret-encryption-key-2026",
      mirrorDir: blocked,
    });
    expect(denylistMirrorWarning(dir)).toBeTruthy();
    const mirrorDir = mkdtempSync(join(tmpdir(), "omcp-mirror-ok-"));
    appendRevocations({
      stateDir: dir,
      hookKey: "unit-test-secret-encryption-key-2026",
      mirrorDir,
    }, [{ id: "k1", tokenHash: "aaa" }]);
    expect(denylistMirrorWarning(dir)).toBeNull();
  });

  it("keeps running when a corrupt denylist blocks the mirror flush", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    ensureDenylist(dir, [], true);
    writeFileSync(join(dir, "denylist-mirror-queue.json"), `${JSON.stringify({ pending: true })}\n`);
    writeFileSync(join(dir, "revoked-keys.json"), "{broken");
    expect(() => flushMirrorQueue({
      stateDir: dir,
      hookKey: "unit-test-secret-encryption-key-2026",
      mirrorDir: join(dir, "mirror"),
    })).not.toThrow();
    expect(denylistMirrorWarning(dir)).toMatch(/unreadable/);
  });

  it("skips the directory fsync on Windows", () => {
    const dir = mkdtempSync(join(tmpdir(), "omcp-deny-"));
    const path = join(dir, "win.json");
    const opened: string[] = [];
    durableWriteJson(path, { windows: true }, {
      platform: "win32",
      openSync: ((filePath: string, flags: string, mode?: number) => {
        opened.push(String(filePath));
        return openSync(filePath, flags, mode);
      }) as typeof import("node:fs").openSync,
    });
    expect(opened.some((item) => item === dir)).toBe(false);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ windows: true });
  });
});
