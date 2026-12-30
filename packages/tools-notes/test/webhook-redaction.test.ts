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
});
