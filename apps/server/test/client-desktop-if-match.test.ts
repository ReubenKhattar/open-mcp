import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { versionHeaders } from "../src/client/api.ts";

const desktopDir = join(dirname(fileURLToPath(import.meta.url)), "../src/client/components/desktop");

function readDesktop(name: string): string {
  return readFileSync(join(desktopDir, name), "utf8");
}

describe("versionHeaders", () => {
  it("sends a quoted If-Match for a positive version", () => {
    expect(versionHeaders(1)).toEqual({ "If-Match": '"1"' });
    expect(versionHeaders(12)).toEqual({ "If-Match": '"12"' });
  });

  it("omits If-Match when the version is missing", () => {
    expect(versionHeaders(undefined)).toEqual({});
    expect(versionHeaders(0)).toEqual({});
  });
});

describe("desktop client versioned writes", () => {
  it("sends If-Match on Manage project archive and restore", () => {
    const source = readDesktop("ManagePanel.tsx");
    expect(source).toMatch(/\/archive`, \{ method: "POST", headers: versionHeaders\(project\.version\) \}/);
    expect(source).toMatch(/\/restore`, \{ method: "POST", headers: versionHeaders\(project\.version\) \}/);
    expect(source).toMatch(/err\.status === 409/);
  });

  it("sends If-Match on Settings hook delete and refreshes after a conflict", () => {
    const source = readDesktop("DesktopSettings.tsx");
    expect(source).toMatch(/\/api\/hooks\/\$\{hook\.id\}`, \{ method: "DELETE", headers: versionHeaders\(hook\.version\) \}/);
    expect(source).toMatch(/err\.status === 409\) void load\(\)/);
  });

  it("sends If-Match on Settings Space rename and delete", () => {
    const source = readDesktop("DesktopSettings.tsx");
    expect(source).toMatch(/\/api\/spaces\/\$\{renameId\}`, \{ method: "PATCH", headers: versionHeaders\(spaceVersion/);
    expect(source).toMatch(/\/api\/spaces\/\$\{deleting\.id\}`, \{ method: "DELETE", headers: versionHeaders\(spaceVersion\(deleting\)\)/);
  });
});
