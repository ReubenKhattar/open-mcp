import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenMcpAppInstance } from "../src/server/app.js";
import { adminJson, createKey, keyJson, mcpCall, startScopeApp } from "./key-scope-helpers.js";

const HIDDEN_TITLE = "payroll secret zebra";

describe("webhook routes redact scoped record echoes", () => {
  let instance: OpenMcpAppInstance;
  let hiddenId: string;
  let writeToken: string;
  let hookId: string;
  let hookVersion: number;

  beforeAll(async () => {
    instance = await startScopeApp();
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "pub" }) });
    await adminJson(instance, "/api/labels", { method: "POST", body: JSON.stringify({ name: "payroll" }) });
    const hidden = await adminJson(instance, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: HIDDEN_TITLE, body: "classified", tags: ["payroll"], kind: "task" }),
    });
    hiddenId = (hidden.body.note as { id: string }).id;
    const hook = await adminJson(instance, "/api/hooks", {
      method: "POST",
      body: JSON.stringify({ name: "Audit hook", url: "http://127.0.0.1:9/audit-redact" }),
    });
    hookId = (hook.body.hook as { id: string }).id;
    hookVersion = (hook.body.hook as { version: number }).version;
    const scoped = await createKey(instance, { label: "pub-writer", access: "write", labelNames: ["pub"] });
    writeToken = scoped.token;
  });

  afterAll(async () => {
    await instance.close();
  });

  it("denies a scoped key on webhook delivery logs and hook updates", async () => {
    const listed = await keyJson(instance, writeToken, "/api/webhooks/deliveries");
    expect(listed.res.status).toBe(403);
    const stale = await keyJson(instance, writeToken, `/api/hooks/${hookId}`, {
      method: "PATCH",
      headers: { "If-Match": `"${hookVersion}"` },
      body: JSON.stringify({ name: "Audit hook", url: "http://127.0.0.1:9/audit-redact" }),
    });
    expect(stale.res.status).toBe(403);
    const mcp = await mcpCall(instance, writeToken, "list_webhook_deliveries", {});
    expect(mcp.body.error?.code === -32001 || mcp.res.status === 403 || /admin|denied|scope/i.test(mcp.text)).toBe(true);
  });

  it("returns 409 for a stale hook delete and leaves the hook in place", async () => {
    const created = await adminJson(instance, "/api/hooks", {
      method: "POST",
      body: JSON.stringify({ name: "Stale delete API hook", url: "http://127.0.0.1:9/stale-delete-api" }),
    });
    const hook = created.body.hook as { id: string; version: number; name: string; url: string };
    await adminJson(instance, `/api/hooks/${hook.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Stale delete API hook renamed", url: hook.url }),
    });
    const stale = await adminJson(instance, `/api/hooks/${hook.id}`, {
      method: "DELETE",
      headers: { "If-Match": `"${hook.version}"` },
    });
    expect(stale.res.status).toBe(409);
    const listed = await adminJson(instance, "/api/hooks");
    expect(((listed.body.hooks as { id: string }[]) ?? []).some((item) => item.id === hook.id)).toBe(true);
  });

  it("redacts a stale hook conflict current payload if a record is echoed", async () => {
    await adminJson(instance, `/api/hooks/${hookId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Audit hook renamed", url: "http://127.0.0.1:9/audit-redact" }),
    });
    const stale = await adminJson(instance, `/api/hooks/${hookId}`, {
      method: "PATCH",
      headers: { "If-Match": `"${hookVersion}"` },
      body: JSON.stringify({ name: "Audit hook", url: "http://127.0.0.1:9/audit-redact" }),
    });
    expect(stale.res.status).toBe(409);
    expect(JSON.stringify(stale.body)).not.toContain(HIDDEN_TITLE);
    expect(JSON.stringify(stale.body)).not.toContain(hiddenId);
  });

  it("lets an admin delivery log include the record title", async () => {
    await instance.notesStore.notifyNoteChange({
      id: hiddenId,
      event: "created",
      title: HIDDEN_TITLE,
      status: "open",
      for: "",
      project: "Inbox",
    });
    await instance.notesStore.flushNotifications();
    const listed = await adminJson(instance, "/api/webhooks/deliveries?record_id=" + hiddenId);
    expect(listed.res.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain(HIDDEN_TITLE);
  });
});
