import { describe, expect, it } from "vitest";
import { redactWebhookPayload } from "../src/key-scope.js";
import type { BoardNote } from "../src/types.js";

function note(partial: Partial<BoardNote> & Pick<BoardNote, "id" | "title">): BoardNote {
  return {
    body: "",
    project: "Inbox",
    folder: "Notes",
    source: "",
    tags: [],
    kind: "task",
    audience: "",
    status: "open",
    priority: "normal",
    claimedBy: "",
    callerId: "",
    assignedToId: "",
    watchList: [],
    groupId: "",
    pinned: false,
    dailyOn: "",
    trashedAt: "",
    createdAt: "",
    updatedAt: "",
    parentId: "",
    relatedTo: [],
    blockedBy: [],
    blocking: [],
    subtaskCount: 0,
    openBlockerCount: 0,
    version: 1,
    ...partial,
  } as BoardNote;
}

describe("webhook payload key-scope redaction", () => {
  it("hides a record the key cannot see", () => {
    const visible = note({ id: "pub-1", title: "Public card", tags: ["pub"] });
    const hidden = note({ id: "hid-1", title: "payroll secret zebra", tags: ["payroll"] });
    const redacted = redactWebhookPayload(
      {
        event: "updated",
        record: { id: hidden.id, title: hidden.title, parent_id: visible.id },
      },
      {
        access: "write",
        projectIds: [],
        labelNames: ["pub"],
        restrictionMode: "open",
        spaceId: "spc_default",
      },
      [],
      [visible, hidden],
    );
    const text = JSON.stringify(redacted);
    expect(text).not.toContain("payroll secret zebra");
    expect(text).not.toContain(hidden.title);
    expect(text).toContain(hidden.id);
  });

  it("strips sibling comment, changes, and tags when the record is hidden", () => {
    const visible = note({ id: "pub-1", title: "Public card", tags: ["pub"] });
    const hidden = note({ id: "hid-1", title: "payroll secret zebra", tags: ["payroll"] });
    const scope = {
      access: "write" as const,
      projectIds: [],
      labelNames: ["pub"],
      restrictionMode: "open" as const,
      spaceId: "spc_default",
    };
    for (const field of ["comment", "changes", "tags"] as const) {
      const payload: Record<string, unknown> = {
        event: "updated",
        record: { id: hidden.id, title: hidden.title },
        comment: "secret comment about payroll",
        changes: { body: { from: "old secret", to: "new secret" } },
        tags: ["payroll", "secret-tag"],
      };
      const redacted = redactWebhookPayload(payload, scope, [], [visible, hidden]) as Record<string, unknown>;
      const text = JSON.stringify(redacted);
      expect(text, field).not.toContain("secret comment about payroll");
      expect(text, field).not.toContain("old secret");
      expect(text, field).not.toContain("secret-tag");
      expect(redacted.comment).toBeUndefined();
      expect(redacted.changes).toBeUndefined();
      expect(redacted.tags).toBeUndefined();
    }
  });
});
