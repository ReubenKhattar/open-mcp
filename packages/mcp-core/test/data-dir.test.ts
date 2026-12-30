import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePgliteDataDir, resolveStateDir, serverRuntimeDir } from "../src/index.js";

describe("shared PGlite data dir resolution", () => {
  it("resolves the default and relative overrides against apps/server", () => {
    const runtime = serverRuntimeDir();
    expect(runtime.endsWith("/apps/server") || runtime.endsWith("\\apps\\server")).toBe(true);
    expect(resolvePgliteDataDir({})).toBe(resolve(runtime, ".open-mcp-data"));
    expect(resolvePgliteDataDir({ PGLITE_DATA_DIR: ".open-mcp-data" })).toBe(resolve(runtime, ".open-mcp-data"));
    expect(resolvePgliteDataDir({ PGLITE_DATA_DIR: "custom-data" })).toBe(resolve(runtime, "custom-data"));
  });

  it("keeps absolute overrides and memory:// unchanged", () => {
    expect(resolvePgliteDataDir({ PGLITE_DATA_DIR: "/tmp/omcp-abs-data" })).toBe("/tmp/omcp-abs-data");
    expect(resolvePgliteDataDir({ PGLITE_DATA_DIR: "memory://" })).toBe("memory://");
  });

  it("resolves a relative state dir against apps/server", () => {
    expect(resolveStateDir({ pgliteDataDir: resolvePgliteDataDir({}) })).toBe(resolve(serverRuntimeDir(), ".open-mcp-data"));
  });
});
