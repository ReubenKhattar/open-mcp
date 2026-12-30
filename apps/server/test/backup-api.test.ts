import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import {
  BACKUP_UPLOAD_MAX_BYTES,
  decryptBackup,
  encryptBackup,
  readBackupFile,
  restoreBackup,
  writeBackup,
} from "@open-mcp/core";
import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";
import { TEST_ADMIN_PASSWORD, adminHeaders } from "./admin-auth.js";

const HOOK = "unit-test-secret-encryption-key-2026";

describe("backup upload, preview, and restore API", () => {
  const opened: OpenMcpAppInstance[] = [];

  afterEach(async () => {
    while (opened.length) await opened.pop()?.close();
  });

  async function start(dataDir: string): Promise<OpenMcpAppInstance> {
    const instance = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: HOOK,
      adminPassword: TEST_ADMIN_PASSWORD,
    });
    opened.push(instance);
    return instance;
  }

  it("rejects backup upload without admin auth", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-up-auth-")));
    const res = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("rejects a backup upload over the size cap", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-up-size-")));
    const res = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: {
        ...adminHeaders(),
        "content-type": "application/json",
        "content-length": String(BACKUP_UPLOAD_MAX_BYTES + 1),
      },
      body: "{}",
    });
    expect(res.status).toBe(413);
    const body = await res.json() as { error: string };
    expect(body.error).toContain("byte limit");
  });

  it("restores from an uploaded backup on a fresh install", async () => {
    const sourceDir = mkdtempSync(join(tmpdir(), "omcp-src-"));
    const source = await start(sourceDir);
    const created = await source.app.request("http://127.0.0.1:3000/api/board", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ title: "Fresh restore card", body: "keep me" }),
    });
    expect(created.status).toBe(201);
    const backupRes = await source.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(backupRes.status).toBe(201);
    const backupBody = await backupRes.json() as { backup: { id: string } };
    const download = await source.app.request(`http://127.0.0.1:3000/api/backups/${backupBody.backup.id}/download`, {
      headers: adminHeaders(),
    });
    expect(download.status).toBe(200);
    const bytes = Buffer.from(await download.arrayBuffer());
    expect(bytes.toString("utf8")).not.toContain("Fresh restore card");

    const fresh = await start(mkdtempSync(join(tmpdir(), "omcp-fresh-up-")));
    const upload = await fresh.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
        "content-type": "application/json",
      },
      body: bytes,
    });
    expect(upload.status).toBe(200);
    const uploaded = await upload.json() as {
      backup: { id: string };
      preview: { previewId: string; path: string; inactiveKeys: boolean };
    };
    expect(uploaded.preview.previewId).toBe(uploaded.backup.id);
    expect(uploaded.preview.path).toBe("disaster");

    const preview = await fresh.app.request(`http://127.0.0.1:3000/api/backups/${uploaded.backup.id}/restore?dry_run=1`, {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(preview.status).toBe(200);

    const restored = await fresh.app.request(`http://127.0.0.1:3000/api/backups/${uploaded.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true, keepKeysInactive: true }),
    });
    expect(restored.status).toBe(200);
    const board = await fresh.app.request("http://127.0.0.1:3000/api/board", { headers: adminHeaders() });
    const payload = await board.json() as { notes: { title: string }[] };
    expect(payload.notes.some((note) => note.title === "Fresh restore card")).toBe(true);
    const listed = await fresh.app.request("http://127.0.0.1:3000/api/backups", { headers: adminHeaders() });
    const listBody = await listed.json() as { backups: { reason: string }[] };
    expect(listBody.backups.some((row) => row.reason === "pre_restore")).toBe(true);
  });

  it("accepts a multipart phone upload and omits key hashes from the preview", async () => {
    const source = await start(mkdtempSync(join(tmpdir(), "omcp-multi-src-")));
    await source.app.request("http://127.0.0.1:3000/api/keys", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ label: "phone-bot" }),
    });
    const created = await source.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backupBody = await created.json() as { backup: { id: string } };
    const download = await source.app.request(`http://127.0.0.1:3000/api/backups/${backupBody.backup.id}/download`, {
      headers: adminHeaders(),
    });
    const bytes = Buffer.from(await download.arrayBuffer());
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/json" }), "backup.json");
    const fresh = await start(mkdtempSync(join(tmpdir(), "omcp-multi-fresh-")));
    const upload = await fresh.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: { authorization: `Bearer ${TEST_ADMIN_PASSWORD}` },
      body: form,
    });
    expect(upload.status).toBe(200);
    const uploaded = await upload.json() as { preview: Record<string, unknown> };
    const text = JSON.stringify(uploaded.preview);
    expect(text).not.toContain("tokenHash");
    expect(text).not.toContain("token_hash");
    expect(uploaded.preview).toHaveProperty("stayRevoked");
    expect(uploaded.preview).toHaveProperty("becomeActive");
    expect(uploaded.preview).toHaveProperty("heldDeliveries");
    expect(uploaded.preview).toHaveProperty("counts");
  });

  it("rejects tampered and malformed backup uploads", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-bad-up-")));
    const malformed = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: adminHeaders(),
      body: "[]",
    });
    expect(malformed.status).toBe(400);
    const tampered = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({
        format: "open-mcp-backup",
        version: 1,
        key_id: "deadbeef",
        install_id: "ffffffffffffffffffffffffffffffff",
        created_at: "2026-01-01T00:00:00.000Z",
        reason: "../escape",
        nonce: "aa",
        tag: "bb",
        ciphertext: "cc",
      }),
    });
    expect(tampered.status).toBe(400);
  });

  it("rejects restore without an explicit confirm flag", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-noconfirm-")));
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(restored.status).toBe(400);
    const body = await restored.json() as { error: string; code: string; message?: string };
    expect(body.code).toBe("restore_confirm_required");
    expect(body.error).toBe("restore_confirm_required");
    expect(body.message).toBe("Restore requires confirm=true.");
  });

  it("rejects restore confirm values other than boolean true", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-confirm-strict-")));
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    for (const confirm of ["false", "true", 1]) {
      const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({ confirm }),
      });
      expect(restored.status).toBe(400);
      const body = await restored.json() as { error: string; code: string; message?: string };
      expect(body.code).toBe("restore_confirm_required");
      expect(body.error).toBe("restore_confirm_required");
      expect(body.message).toBe("Restore requires confirm=true.");
    }
  });

  it("rejects a chunked upload with no Content-Length once the stream exceeds the cap", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-chunk-")));
    const server = serve({ fetch: instance.app.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const outgoing = request({
          hostname: "127.0.0.1",
          port,
          path: "/api/backups/upload",
          method: "POST",
          headers: {
            authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
            "content-type": "application/json",
            "transfer-encoding": "chunked",
          },
        }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        outgoing.on("error", reject);
        const chunk = Buffer.alloc(1024 * 1024, 97);
        let sent = 0;
        const writeMore = () => {
          while (sent <= BACKUP_UPLOAD_MAX_BYTES) {
            sent += chunk.length;
            if (!outgoing.write(chunk)) {
              outgoing.once("drain", writeMore);
              return;
            }
          }
          outgoing.end();
        };
        writeMore();
      });
      expect(status).toBe(413);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("fails when the generated upload filename already exists with different content", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-collide-"));
    const instance = await start(dataDir);
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string; filename: string; scope: string; spaceId: string } };
    expect(backup.backup.scope).toBe("board");
    expect(backup.backup.spaceId).toBe("");
    const download = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/download`, {
      headers: adminHeaders(),
    });
    const bytes = Buffer.from(await download.arrayBuffer());
    const header = JSON.parse(bytes.toString("utf8")) as { scope?: string; space_id?: string };
    expect(header.scope).toBe("board");
    expect(header.space_id).toBe("");
    const dest = join(dataDir, "backups", backup.backup.filename);
    if (process.platform !== "win32") {
      expect(statSync(dest).mode & 0o777).toBe(0o600);
    }
    const other = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const otherBackup = await other.json() as { backup: { id: string } };
    const otherDownload = await instance.app.request(`http://127.0.0.1:3000/api/backups/${otherBackup.backup.id}/download`, {
      headers: adminHeaders(),
    });
    writeFileSync(dest, Buffer.from(await otherDownload.arrayBuffer()));
    const collided = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: adminHeaders(),
      body: bytes,
    });
    expect(collided.status).toBe(400);
    const body = await collided.json() as { error: string };
    expect(body.error).toBe("upload_failed");
    expect((body as { code?: string }).code).toBe("upload_failed");
  });

  it("re-uploads the original download after the stored copy was rewritten", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-reupload-")));
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    const download = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/download`, {
      headers: adminHeaders(),
    });
    const bytes = Buffer.from(await download.arrayBuffer());
    const uploaded = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: adminHeaders(),
      body: bytes,
    });
    expect(uploaded.status).toBe(200);
    const body = await uploaded.json() as { backup: { id: string; awaitingRestore: boolean } };
    expect(body.backup.id).toBe(backup.backup.id);
    expect(body.backup.awaitingRestore).toBe(true);
  });

  it("returns 409 when the same restore is confirmed twice, including concurrently", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-restore-once-")));
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore?dry_run=1`, {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const confirm = () => instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true }),
    });
    const [first, second] = await Promise.all([confirm(), confirm()]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const again = await confirm();
    expect(again.status).toBe(409);
  });

  it("rejects a cookie-session backup mutation from a foreign Origin", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-bak-csrf-")));
    const login = await instance.app.request("http://127.0.0.1:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
      body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const blocked = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: "https://evil.example" },
      body: "{}",
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ code: "origin_not_allowed" });
  });

  it("keeps install_kind and open_admin_disabled across preview and in-app restore", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-restore-markers-")));
    await instance.db.query(
      `insert into board_settings (key, value, updated_at) values ('install_kind', 'upgrade', now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
    );
    await instance.db.query(
      `insert into board_settings (key, value, updated_at) values ('open_admin_disabled', 'false', now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
    );
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    await instance.db.query("update board_settings set value = 'fresh' where key = 'install_kind'");
    await instance.db.query("update board_settings set value = 'true' where key = 'open_admin_disabled'");
    const preview = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore?dry_run=1`, {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    expect(preview.status).toBe(200);
    const afterPreview = await instance.db.query<{ key: string; value: string }>(
      "select key, value from board_settings where key in ('install_kind', 'open_admin_disabled')",
    );
    expect(afterPreview.rows.find((row) => row.key === "install_kind")?.value).toBe("fresh");
    expect(afterPreview.rows.find((row) => row.key === "open_admin_disabled")?.value).toBe("true");
    const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(restored.status).toBe(200);
    const afterRestore = await instance.db.query<{ key: string; value: string }>(
      "select key, value from board_settings where key in ('install_kind', 'open_admin_disabled')",
    );
    expect(afterRestore.rows.find((row) => row.key === "install_kind")?.value).toBe("fresh");
    expect(afterRestore.rows.find((row) => row.key === "open_admin_disabled")?.value).toBe("true");
  });

  it("keeps install markers and locked admin after restoring a pre-notes_0006 backup", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-pre-notes-0006-"));
    const instance = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: HOOK,
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    opened.push(instance);
    await instance.db.query(
      `insert into board_settings (key, value, updated_at) values ('install_kind', 'upgrade', now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
    );
    await instance.db.query(
      `insert into board_settings (key, value, updated_at) values ('open_admin_disabled', 'true', now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
    );
    const locked = await instance.app.request("http://127.0.0.1:3000/api/keys");
    expect(locked.status).toBe(403);

    const backupPath = await writeBackup({
      db: instance.db,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });
    const snapshot = decryptBackup(readBackupFile(backupPath), HOOK);
    delete snapshot.tables.board_settings;
    snapshot.tables.open_mcp_migrations = (snapshot.tables.open_mcp_migrations ?? []).filter((row) => {
      const id = String(row.id ?? "");
      return id !== "notes_0006_reliable_queue" && !id.startsWith("core_0004") && !id.startsWith("core_0005") && !id.startsWith("core_0007");
    });
    const oldBytes = Buffer.from(JSON.stringify(encryptBackup(snapshot, HOOK, "manual")));
    const oldPath = join(dataDir, "backups", "pre-notes-0006.json");
    writeFileSync(oldPath, oldBytes);

    await restoreBackup({
      db: instance.db,
      stateDir: dataDir,
      backupPath: oldPath,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      rollbackPreV2: true,
    });
    const markers = await instance.db.query<{ key: string; value: string }>(
      "select key, value from board_settings where key in ('install_kind', 'open_admin_disabled')",
    );
    expect(markers.rows.find((row) => row.key === "install_kind")?.value).toBe("upgrade");
    expect(markers.rows.find((row) => row.key === "open_admin_disabled")?.value).toBe("true");
    await instance.close();
    opened.pop();
    const restarted = await createOpenMcpApp({
      pgliteDataDir: dataDir,
      publicUrl: "http://127.0.0.1:3000",
      hookSecret: HOOK,
      adminPassword: "",
      adminToken: "",
      insecureOpenAdmin: true,
    });
    opened.push(restarted);
    const after = await restarted.app.request("http://127.0.0.1:3000/api/keys");
    expect(after.status).toBe(403);
  });

  it("refuses live in-app and upload restore of a pre-notes_0006 backup and keeps admin markers", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omcp-pre-notes-live-"));
    const instance = await start(dataDir);
    await instance.db.query(
      `insert into board_settings (key, value, updated_at) values ('install_kind', 'fresh', now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
    );
    await instance.db.query(
      `insert into board_settings (key, value, updated_at) values ('open_admin_disabled', 'true', now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
    );
    const backupPath = await writeBackup({
      db: instance.db,
      stateDir: dataDir,
      backupDir: join(dataDir, "backups"),
      hookKey: HOOK,
      reason: "manual",
    });
    const snapshot = decryptBackup(readBackupFile(backupPath), HOOK);
    delete snapshot.tables.board_settings;
    snapshot.tables.open_mcp_migrations = (snapshot.tables.open_mcp_migrations ?? []).filter((row) => {
      const id = String(row.id ?? "");
      return id !== "notes_0006_reliable_queue" && !id.startsWith("core_0004") && !id.startsWith("core_0005") && !id.startsWith("core_0007");
    });
    const oldBytes = Buffer.from(JSON.stringify(encryptBackup(snapshot, HOOK, "manual")));
    const upload = await instance.app.request("http://127.0.0.1:3000/api/backups/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TEST_ADMIN_PASSWORD}`,
        "content-type": "application/json",
      },
      body: oldBytes,
    });
    expect(upload.status).toBe(200);
    const uploaded = await upload.json() as { backup: { id: string }; preview: { schemaCompatible: boolean } };
    expect(uploaded.preview.schemaCompatible).toBe(false);
    const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${uploaded.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(restored.status).toBe(400);
    const markers = await instance.db.query<{ key: string; value: string }>(
      "select key, value from board_settings where key in ('install_kind', 'open_admin_disabled')",
    );
    expect(markers.rows.find((row) => row.key === "install_kind")?.value).toBe("fresh");
    expect(markers.rows.find((row) => row.key === "open_admin_disabled")?.value).toBe("true");
    const denied = await instance.app.request("http://127.0.0.1:3000/api/keys");
    expect(denied.status).toBe(401);
  });

  it("records one restore completion hook per restored Space after in-app restore", async () => {
    const instance = await start(mkdtempSync(join(tmpdir(), "omcp-restore-hook-")));
    const created = await instance.app.request("http://127.0.0.1:3000/api/backups", {
      method: "POST",
      headers: adminHeaders(),
      body: "{}",
    });
    const backup = await created.json() as { backup: { id: string } };
    instance.notesStore.lastRestoreCompletedSpaces = [];
    const restored = await instance.app.request(`http://127.0.0.1:3000/api/backups/${backup.backup.id}/restore`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(restored.status).toBe(200);
    expect(instance.notesStore.lastRestoreCompletedSpaces).toEqual(["spc_default"]);
  });
});
