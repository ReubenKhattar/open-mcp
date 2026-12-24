import { isSealedSecret, openSecret, sealSecret } from "@open-mcp/core";
import type { MemberWebhookPayload, NoteNotice } from "./types.js";

const DEV_FALLBACK_HOOK_KEY = "open-mcp-local-dev-hook-encryption-key";

export function resolveHookSecret(explicitKey?: string): string {
  const key =
    explicitKey?.trim() ||
    process.env.OPEN_MCP_HOOK_KEY?.trim() ||
    process.env.NOTE_HOOK_KEY?.trim() ||
    "";
  if (key.length >= 16) return key;
  return DEV_FALLBACK_HOOK_KEY;
}

export function encryptHookBearer(plain: string, explicitKey?: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return "";
  return sealSecret(trimmed, resolveHookSecret(explicitKey));
}

export function decryptHookBearer(stored: string, explicitKey?: string): string {
  if (!stored) return "";
  if (!isSealedSecret(stored)) return stored;
  return openSecret(stored, resolveHookSecret(explicitKey));
}

export function normalizeHookUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    return null;
  }
  if (url.username || url.password) return null;
  url.hash = "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url.toString();
}

export interface WebhookTarget {
  url: string;
  bearer: string;
}

export function deduplicateTargets(targets: WebhookTarget[]): WebhookTarget[] {
  const out: WebhookTarget[] = [];
  const seen = new Map<string, number>();
  for (const target of targets) {
    const url = normalizeHookUrl(target.url);
    if (!url) continue;
    const bearer = target.bearer.trim();
    const idx = seen.get(url);
    if (idx === undefined) {
      seen.set(url, out.length);
      out.push({ url, bearer });
    } else if (!out[idx].bearer && bearer) {
      out[idx].bearer = bearer;
    }
  }
  return out;
}

async function postJson(url: string, bearer: string, body: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return fetch(url, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(4000),
  });
}

export async function dispatchNoteWebhooks(notice: NoteNotice, targets: WebhookTarget[]): Promise<void> {
  const deduped = deduplicateTargets(targets);
  if (deduped.length === 0) return;
  const body = JSON.stringify({
    id: notice.id,
    event: notice.event,
    title: notice.title,
    status: notice.status,
    for: notice.for,
    project: notice.project,
  });
  await Promise.all(
    deduped.map((target) => postJson(target.url, target.bearer, body).catch(() => undefined)),
  );
}

export async function testWebhookEndpoint(url: string, bearer: string): Promise<{ ok: boolean; status?: number; text: string }> {
  const normalized = normalizeHookUrl(url);
  if (!normalized) {
    return { ok: false, text: "Invalid webhook URL (must be https:// or localhost http://)." };
  }
  try {
    const res = await postJson(normalized, bearer, JSON.stringify({ test: true, source: "open-mcp" }));
    return {
      ok: res.ok,
      status: res.status,
      text: `Webhook responded with HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      text: err instanceof Error ? `Webhook request failed: ${err.message}` : "Webhook request failed.",
    };
  }
}

export async function postMemberWebhook(
  url: string,
  bearer: string,
  payload: MemberWebhookPayload,
): Promise<{ ok: boolean; status?: number; latencyMs: number; text: string }> {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    const latencyMs = Date.now() - started;
    return {
      ok: res.ok,
      status: res.status,
      latencyMs,
      text: `Webhook responded with HTTP ${res.status} in ${latencyMs}ms.`,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    return {
      ok: false,
      latencyMs,
      text: err instanceof Error ? `Webhook request failed: ${err.message}` : "Webhook request failed.",
    };
  }
}

export async function dispatchMemberWebhooks(
  deliveries: { url: string; bearer: string; payload: MemberWebhookPayload }[],
): Promise<void> {
  if (deliveries.length === 0) return;
  await Promise.all(
    deliveries.map((item) => postMemberWebhook(item.url, item.bearer, item.payload).catch(() => undefined)),
  );
}
