import { describe, expect, it } from "vitest";
import { parseRoute, redirectLegacyHash, serializeRoute } from "../src/client/lib/routes";

describe("Board v2 route map and old-URL redirects", () => {
  it("redirects legacy hashes onto v2 routes", () => {
    expect(redirectLegacyHash("", false).hash).toBe("#/work");
    expect(redirectLegacyHash("", true).hash).toBe("#/first-run");
    expect(redirectLegacyHash("", false).redirected).toBe(false);
    expect(redirectLegacyHash("#board", false).hash).toBe("#/work");
    expect(redirectLegacyHash("#assigned", false).hash).toBe("#/work?view=assigned");
    expect(redirectLegacyHash("#opened", false).hash).toBe("#/work?view=opened");
    expect(redirectLegacyHash("#mygroups", false).hash).toBe("#/work?view=groups");
    expect(redirectLegacyHash("#unassigned", false).hash).toBe("#/work?view=unassigned");
    expect(redirectLegacyHash("#queue", false).hash).toBe("#/work?view=queue");
    expect(redirectLegacyHash("#directory", false)).toMatchObject({ hash: "#/members", movedNote: "members" });
    expect(redirectLegacyHash("#webhooks", false).hash).toBe("#/members");
    expect(redirectLegacyHash("#groups", false)).toMatchObject({ hash: "#/members/groups", movedNote: "members" });
    expect(redirectLegacyHash("#keys", false).hash).toBe("#/connect");
    expect(redirectLegacyHash("#setup", true).hash).toBe("#/first-run");
    expect(redirectLegacyHash("#setup", false).hash).toBe("#/settings");
  });

  it("parses v2 routes including ids and query", () => {
    expect(parseRoute("#/work?view=assigned&space=work")).toMatchObject({
      area: "work",
      workView: "assigned",
      spaceSlug: "work",
    });
    expect(parseRoute("#/work/record/rec_1?space=default")).toMatchObject({
      area: "work",
      recordId: "rec_1",
      spaceSlug: "default",
    });
    expect(parseRoute("#/members/groups/grp_1")).toMatchObject({ area: "members", groups: true, groupId: "grp_1" });
    expect(parseRoute("#/connect?key=key_1")).toMatchObject({ area: "connect", keyId: "key_1" });
    expect(parseRoute("#/settings/security")).toMatchObject({ area: "settings", settingsSection: "security" });
    expect(parseRoute("#/first-run").area).toBe("first-run");
  });

  it("serializes routes back to hashes", () => {
    expect(serializeRoute(parseRoute("#/work?view=queue"))).toBe("#/work?view=queue");
    expect(serializeRoute(parseRoute("#/work/record/abc"))).toBe("#/work/record/abc");
    expect(serializeRoute(parseRoute("#/members/groups"))).toBe("#/members/groups");
  });
});
