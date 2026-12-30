import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const DEV_FALLBACK_HOOK_KEY = "open-mcp-local-dev-hook-encryption-key";
export const DENYLIST_VERSION = 1;

export interface DenylistEntry {
  id: string;
  tokenHash: string;
}

export interface DenylistFile {
  version: number;
  installId: string;
  entries: DenylistEntry[];
}

export interface RevocationContext {
  stateDir: string;
  hookKey?: string;
  mirrorDir?: string;
}

function denylistPath(stateDir: string): string {
  return join(stateDir, "revoked-keys.json");
}

function sleep(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Short retry wait for Windows rename races.
  }
}

export interface DurableWriteHooks {
  renameSync?: typeof renameSync;
  fsyncSync?: typeof fsyncSync;
  openSync?: typeof openSync;
  platform?: NodeJS.Platform;
}

function restrictOwnerOnly(filePath: string): void {
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows and some filesystems ignore POSIX modes.
  }
}

export function durableWriteJson(filePath: string, value: unknown, hooks: DurableWriteHooks = {}): void {
  const rename = hooks.renameSync ?? renameSync;
  const fsync = hooks.fsyncSync ?? fsyncSync;
  const open = hooks.openSync ?? openSync;
  const platform = hooks.platform ?? process.platform;
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = open(tempPath, "w", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fsync(fd);
  } finally {
    closeSync(fd);
  }
  restrictOwnerOnly(tempPath);
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      rename(tempPath, filePath);
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY") throw err;
      sleep(20 * (attempt + 1));
    }
  }
  if (lastError) throw lastError;
  restrictOwnerOnly(filePath);
  if (platform !== "win32") {
    const dirFd = open(dirname(filePath), "r");
    try {
      fsync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  }
}

export function denylistPathFor(stateDir: string): string {
  return denylistPath(stateDir);
}

export function readDenylist(stateDir: string): DenylistFile | null {
  const path = denylistPath(stateDir);
  if (!existsSync(path)) return null;
  let parsed: DenylistFile;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as DenylistFile;
  } catch {
    throw new Error(`Revoked-key denylist is unreadable: ${path}. Refusing to mint a new install id.`);
  }
  if (!parsed || parsed.version !== DENYLIST_VERSION || !parsed.installId || !Array.isArray(parsed.entries)) {
    throw new Error(`Revoked-key denylist is unreadable: ${path}. Refusing to mint a new install id.`);
  }
  return parsed;
}

export function writeDenylist(stateDir: string, file: DenylistFile): void {
  durableWriteJson(denylistPath(stateDir), file);
}

export function unionDenylist(entries: DenylistEntry[]): DenylistEntry[] {
  const seen = new Set<string>();
  const out: DenylistEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.id}\n${entry.tokenHash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: entry.id, tokenHash: entry.tokenHash });
  }
  return out;
}

export function denylistHas(file: DenylistFile | null, id: string, tokenHash: string): boolean {
  if (!file) return false;
  return file.entries.some((entry) => entry.id === id || entry.tokenHash === tokenHash);
}

export function ensureDenylist(stateDir: string, revoked: DenylistEntry[], fresh: boolean): DenylistFile {
  const existing = readDenylist(stateDir);
  if (existing) return existing;
  if (!fresh && existsSync(denylistPath(stateDir))) {
    throw new Error(`Revoked-key denylist is unreadable: ${denylistPath(stateDir)}. Refusing to mint a new install id.`);
  }
  const file: DenylistFile = {
    version: DENYLIST_VERSION,
    installId: randomBytes(16).toString("hex"),
    entries: fresh ? [] : unionDenylist(revoked),
  };
  writeDenylist(stateDir, file);
  return file;
}

export function appendRevocations(ctx: RevocationContext, entries: DenylistEntry[]): DenylistFile {
  const current = readDenylist(ctx.stateDir);
  if (!current) {
    throw new Error("Revoked-key denylist is missing or unreadable");
  }
  const next: DenylistFile = {
    ...current,
    entries: unionDenylist([...current.entries, ...entries]),
  };
  writeDenylist(ctx.stateDir, next);
  queueMirror(ctx, next);
  return next;
}

export function hookKeyId(hookKey: string): string {
  return createHash("sha256").update(hookKey, "utf8").digest("hex").slice(0, 8);
}

export function usableHookKey(hookKey: string | undefined): string {
  const key = hookKey?.trim() || "";
  if (key.length < 16 || key === DEV_FALLBACK_HOOK_KEY) {
    throw new Error("Set OPEN_MCP_HOOK_KEY before backing up.");
  }
  return key;
}

function queuePath(stateDir: string): string {
  return join(stateDir, "denylist-mirror-queue.json");
}

function queueMirror(ctx: RevocationContext, file: DenylistFile): void {
  const mirrorDir = ctx.mirrorDir?.trim() || process.env.OPEN_MCP_BACKUP_MIRROR_DIR?.trim();
  if (!mirrorDir) return;
  try {
    writeMirror(ctx, file, mirrorDir);
    clearMirrorQueue(ctx.stateDir);
  } catch (err) {
    durableWriteJson(queuePath(ctx.stateDir), {
      pending: true,
      error: err instanceof Error ? err.message : String(err),
      at: new Date().toISOString(),
    });
  }
}

export function writeMirror(ctx: RevocationContext, file: DenylistFile, mirrorDir: string): void {
  const hookKey = usableHookKey(ctx.hookKey);
  mkdirSync(mirrorDir, { recursive: true });
  const encrypted = encryptMirrorPayload(file, hookKey, file.installId);
  durableWriteJson(join(mirrorDir, "revoked-keys.json.enc"), encrypted);
  mirrorFlushErrors.delete(ctx.stateDir);
}

function encryptMirrorPayload(value: unknown, hookKey: string, installId: string): unknown {
  const key = Buffer.from(hkdfSync("sha256", hookKey, Buffer.alloc(0), "open-mcp-backup-v1", 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return {
    format: "open-mcp-denylist-mirror",
    version: 1,
    key_id: hookKeyId(hookKey),
    install_id: installId,
    nonce: nonce.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

function decodeMirrorEnvelope(raw: string, hookKey: string): DenylistFile | null {
  try {
    const envelope = JSON.parse(raw) as {
      key_id: string;
      nonce: string;
      tag: string;
      ciphertext: string;
    };
    const previous = process.env.OPEN_MCP_HOOK_KEY_PREVIOUS?.trim();
    const candidates = [hookKey, previous].filter((item): item is string => Boolean(item));
    for (const candidate of candidates) {
      if (hookKeyId(candidate) !== envelope.key_id) continue;
      const key = Buffer.from(hkdfSync("sha256", candidate, Buffer.alloc(0), "open-mcp-backup-v1", 32));
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.nonce, "base64"));
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plain) as DenylistFile;
    }
    return null;
  } catch {
    return null;
  }
}

export function readMirror(mirrorDir: string, hookKey: string): DenylistFile | null {
  const path = join(mirrorDir, "revoked-keys.json.enc");
  if (!existsSync(path)) return null;
  try {
    return decodeMirrorEnvelope(readFileSync(path, "utf8"), hookKey);
  } catch {
    return null;
  }
}

export async function readMirrorAsync(
  mirrorDir: string,
  hookKey: string,
  timeoutMs = 1500,
): Promise<DenylistFile | null> {
  const path = join(mirrorDir, "revoked-keys.json.enc");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      readFile(path, "utf8"),
      new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    return decodeMirrorEnvelope(raw, hookKey);
  } catch (err) {
    if (err instanceof Error && err.message === "timeout") throw err;
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function clearMirrorQueue(stateDir: string): void {
  const path = queuePath(stateDir);
  if (existsSync(path)) durableWriteJson(path, { pending: false, at: new Date().toISOString() });
}

export function mirrorQueuePending(stateDir: string): boolean {
  const path = queuePath(stateDir);
  if (!existsSync(path)) return false;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pending?: boolean };
    return Boolean(parsed.pending);
  } catch {
    return true;
  }
}

let mirrorFlushInFlight = false;
const mirrorFlushErrors = new Map<string, string>();

function recordMirrorFlushError(stateDir: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  mirrorFlushErrors.set(stateDir, message);
  console.error(`[open-mcp] Denylist mirror sync failed: ${message}`);
  try {
    durableWriteJson(queuePath(stateDir), {
      pending: true,
      error: message,
      at: new Date().toISOString(),
    });
  } catch {
    // The in-memory warning still surfaces if the queue file cannot be written.
  }
}

export function denylistMirrorWarning(stateDir: string): string | null {
  const remembered = mirrorFlushErrors.get(stateDir);
  if (remembered) return remembered;
  const path = queuePath(stateDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pending?: boolean; error?: string };
    if (parsed.pending && parsed.error) return parsed.error;
    return parsed.pending ? "Revocation mirror sync pending" : null;
  } catch {
    return "Revocation mirror queue is unreadable";
  }
}

export function flushMirrorQueue(ctx: RevocationContext): void {
  if (mirrorFlushInFlight) return;
  mirrorFlushInFlight = true;
  try {
    if (!mirrorQueuePending(ctx.stateDir)) return;
    const file = readDenylist(ctx.stateDir);
    const mirrorDir = ctx.mirrorDir?.trim() || process.env.OPEN_MCP_BACKUP_MIRROR_DIR?.trim();
    if (!file || !mirrorDir) return;
    writeMirror(ctx, file, mirrorDir);
    clearMirrorQueue(ctx.stateDir);
    mirrorFlushErrors.delete(ctx.stateDir);
  } catch (err) {
    recordMirrorFlushError(ctx.stateDir, err);
  } finally {
    mirrorFlushInFlight = false;
  }
}
