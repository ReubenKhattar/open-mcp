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
  targetType?: "member" | "group" | "global";
  targetId?: string;
  targetName?: string;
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
      out.push({ ...target, url, bearer });
    } else if (!out[idx].bearer && bearer) {
      out[idx] = { ...out[idx], bearer };
    }
  }
  return out;
}

const SECRET_KEY = /^(authorization|bearer|secret|token|password|webhook_secret|webhooksecret|webhook_bearer|webhookbearer)$/i;

export function sanitizeWebhookPayload(payload: unknown): string {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        if (SECRET_KEY.test(key) || /authorization/i.test(key)) continue;
        out[key] = walk(nested);
      }
      return out;
    }
    if (typeof value === "string" && /^Bearer\s+\S+/i.test(value)) return "[redacted]";
    return value;
  };
  try {
    return JSON.stringify(walk(payload) ?? {});
  } catch {
    return "{}";
  }
}

export interface WebhookAttemptResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  text: string;
}

export interface WebhookRetryOptions {
  maxAttempts?: number;
  retryBaseMs?: number;
}

export function resolveWebhookRetryOptions(explicit?: WebhookRetryOptions): Required<WebhookRetryOptions> {
  const envAttempts = Number(process.env.OPEN_MCP_WEBHOOK_MAX_ATTEMPTS ?? "");
  const envBase = Number(process.env.OPEN_MCP_WEBHOOK_RETRY_MS ?? "");
  const maxAttempts = Math.min(Math.max(explicit?.maxAttempts ?? (Number.isFinite(envAttempts) && envAttempts > 0 ? envAttempts : 3), 1), 8);
  const retryBaseMs = Math.max(explicit?.retryBaseMs ?? (Number.isFinite(envBase) && envBase >= 0 ? envBase : 150), 0);
  return { maxAttempts, retryBaseMs };
}

export function shouldRetryWebhook(result: WebhookAttemptResult): boolean {
  if (result.ok) return false;
  if (result.status !== undefined && result.status >= 400 && result.status < 500) return false;
  return true;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function postJson(url: string, bearer: string, body: string, timeoutMs = 4000): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return fetch(url, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function postWebhookJson(
  url: string,
  bearer: string,
  body: string,
  timeoutMs = 8000,
): Promise<WebhookAttemptResult> {
  const started = Date.now();
  try {
    const res = await postJson(url, bearer, body, timeoutMs);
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

export async function deliverWithRetry(
  send: () => Promise<WebhookAttemptResult>,
  options?: WebhookRetryOptions,
  onAttempt?: (result: WebhookAttemptResult, attempt: number) => Promise<void> | void,
): Promise<WebhookAttemptResult & { attemptCount: number }> {
  const { maxAttempts, retryBaseMs } = resolveWebhookRetryOptions(options);
  let last: WebhookAttemptResult = { ok: false, latencyMs: 0, text: "Webhook request failed." };
  let attemptCount = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    last = await send();
    attemptCount = attempt;
    await onAttempt?.(last, attempt);
    if (last.ok || !shouldRetryWebhook(last) || attempt === maxAttempts) break;
    await sleep(retryBaseMs * 2 ** (attempt - 1));
  }
  return { ...last, attemptCount };
}

export interface DeliveryLogInput {
  targetType: "member" | "group" | "global";
  targetId: string;
  targetName: string;
  targetUrl: string;
  event: string;
  recordId: string;
  payload: unknown;
}

export type DeliveryLogger = {
  begin(input: DeliveryLogInput): Promise<string>;
  recordAttempt(id: string, result: WebhookAttemptResult, attemptCount: number): Promise<void>;
};

export async function dispatchNoteWebhooks(
  notice: NoteNotice,
  targets: WebhookTarget[],
  logger?: DeliveryLogger,
  retry?: WebhookRetryOptions,
): Promise<void> {
  const deduped = deduplicateTargets(targets);
  if (deduped.length === 0) return;
  const payload = {
    id: notice.id,
    event: notice.event,
    title: notice.title,
    status: notice.status,
    for: notice.for,
    project: notice.project,
  };
  const body = JSON.stringify(payload);
  await Promise.all(
    deduped.map(async (target) => {
      const deliveryId = logger
        ? await logger.begin({
            targetType: target.targetType ?? "global",
            targetId: target.targetId ?? "",
            targetName: target.targetName ?? "",
            targetUrl: target.url,
            event: notice.event,
            recordId: notice.id,
            payload,
          })
        : "";
      await deliverWithRetry(
        () => postWebhookJson(target.url, target.bearer, body, 4000),
        retry,
        async (result, attempt) => {
          if (logger && deliveryId) await logger.recordAttempt(deliveryId, result, attempt);
        },
      ).catch(() => undefined);
    }),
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
  return postWebhookJson(url, bearer, JSON.stringify(payload), 8000);
}

export async function dispatchMemberWebhooks(
  deliveries: { url: string; bearer: string; payload: MemberWebhookPayload; targetId?: string; targetName?: string }[],
  logger?: DeliveryLogger,
  retry?: WebhookRetryOptions,
): Promise<void> {
  if (deliveries.length === 0) return;
  await Promise.all(
    deliveries.map(async (item) => {
      const deliveryId = logger
        ? await logger.begin({
            targetType: "member",
            targetId: item.targetId ?? item.payload.recipient.id,
            targetName: item.targetName ?? item.payload.recipient.name,
            targetUrl: item.url,
            event: item.payload.event,
            recordId: typeof item.payload.record?.id === "string" ? item.payload.record.id : "",
            payload: item.payload,
          })
        : "";
      await deliverWithRetry(
        () => postMemberWebhook(item.url, item.bearer, item.payload),
        retry,
        async (result, attempt) => {
          if (logger && deliveryId) await logger.recordAttempt(deliveryId, result, attempt);
        },
      ).catch(() => undefined);
    }),
  );
}
