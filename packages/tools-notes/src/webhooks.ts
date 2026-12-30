import { isSealedSecret, openSecret, sealSecret } from "@open-mcp/core";
import { Agent, fetch as undiciFetch } from "undici";
import type { MemberWebhookPayload, NoteNotice } from "./types.js";
import {
  webhookSignatureHeaders,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_ID_HEADER,
} from "./signing.js";
import {
  envAllowsLanHttp,
  envRevokesGrandfatheredLanHttp,
  normalizeWebhookUrl,
  resolvePinnedWebhookDestination,
  webhookUrlError,
  type PinnedWebhookDestination,
  type WebhookUrlPolicy,
} from "./webhook-url.js";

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

export function defaultWebhookUrlPolicy(overrides: WebhookUrlPolicy = {}): WebhookUrlPolicy {
  return {
    allowLanHttp: overrides.allowLanHttp ?? envAllowsLanHttp(),
    grandfatherStoredLanHttp: overrides.grandfatherStoredLanHttp,
    revokeGrandfatheredLanHttp: overrides.revokeGrandfatheredLanHttp ?? envRevokesGrandfatheredLanHttp(),
  };
}

export function normalizeHookUrl(raw: string, policy?: WebhookUrlPolicy): string | null {
  return normalizeWebhookUrl(raw, defaultWebhookUrlPolicy(policy));
}

export interface WebhookTarget {
  url: string;
  bearer: string;
  signingSecret?: string;
  targetType?: "member" | "group" | "global";
  targetId?: string;
  targetName?: string;
}

export function deduplicateTargets(targets: WebhookTarget[]): WebhookTarget[] {
  const out: WebhookTarget[] = [];
  const seen = new Map<string, number>();
  for (const target of targets) {
    const url = normalizeHookUrl(target.url, { grandfatherStoredLanHttp: true });
    if (!url) continue;
    const bearer = target.bearer.trim();
    const key = `${target.targetType ?? "global"}:${target.targetId ?? url}`;
    const idx = seen.get(key) ?? seen.get(url);
    if (idx === undefined) {
      seen.set(key, out.length);
      seen.set(url, out.length);
      out.push({ ...target, url, bearer });
    } else if (!out[idx].bearer && bearer) {
      out[idx] = { ...out[idx], bearer };
    }
  }
  return out;
}

const SECRET_KEY = /^(authorization|bearer|secret|token|password|webhook_secret|webhooksecret|webhook_bearer|webhookbearer|signing_secret|signingsecret|webhook_signing_secret|webhooksigningsecret)$/i;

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
  bodySnippet?: string;
}

export interface WebhookRetryOptions {
  maxAttempts?: number;
  retryBaseMs?: number;
  maxAgeMs?: number;
}

export function resolveWebhookRetryOptions(explicit?: WebhookRetryOptions): Required<WebhookRetryOptions> {
  const envAttempts = Number(process.env.OPEN_MCP_WEBHOOK_MAX_ATTEMPTS ?? "");
  const envBase = Number(process.env.OPEN_MCP_WEBHOOK_RETRY_MS ?? "");
  const envAge = Number(process.env.OPEN_MCP_WEBHOOK_MAX_AGE_MS ?? "");
  const maxAttempts = Math.min(
    Math.max(explicit?.maxAttempts ?? (Number.isFinite(envAttempts) && envAttempts > 0 ? envAttempts : 8), 1),
    32,
  );
  const retryBaseMs = Math.max(explicit?.retryBaseMs ?? (Number.isFinite(envBase) && envBase >= 0 ? envBase : 500), 0);
  const maxAgeMs = Math.max(
    explicit?.maxAgeMs ?? (Number.isFinite(envAge) && envAge > 0 ? envAge : 24 * 60 * 60 * 1000),
    1000,
  );
  return { maxAttempts, retryBaseMs, maxAgeMs };
}

export function shouldRetryWebhook(result: WebhookAttemptResult): boolean {
  if (result.ok) return false;
  if (result.status === 429) return true;
  if (result.status !== undefined && result.status >= 400 && result.status < 500) return false;
  return true;
}

export function backoffWithJitter(attempt: number, retryBaseMs: number): number {
  const exp = Math.max(retryBaseMs, 0) * 2 ** Math.max(attempt - 1, 0);
  const capped = Math.min(exp, 15 * 60 * 1000);
  const jitter = capped * 0.25 * Math.random();
  return Math.round(capped + jitter);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface WebhookSendOptions {
  bearer?: string;
  signingSecret?: string;
  previousSigningSecret?: string;
  deliveryId?: string;
  eventId?: string;
  event?: string;
  timeoutMs?: number;
  urlPolicy?: WebhookUrlPolicy;
}

function pinnedDispatcher(destination: PinnedWebhookDestination): Agent | undefined {
  if (destination.addresses.length === 0) return undefined;
  return new Agent({
    connect: {
      lookup(_hostname, options, callback) {
        const records = destination.addresses.map((item) => ({
          address: item.address,
          family: item.family,
        }));
        if (options && typeof options === "object" && "all" in options && options.all) {
          callback(null, records);
          return;
        }
        const first = records[0];
        callback(null, first.address, first.family);
      },
    },
  });
}

const WEBHOOK_BODY_SNIPPET_BYTES = 2048;

interface PostedWebhook {
  ok: boolean;
  status: number;
  snippet: string;
}

async function readBoundedSnippet(
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null,
  signal: AbortSignal,
): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < WEBHOOK_BODY_SNIPPET_BYTES) {
      if (signal.aborted) break;
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<{ done: boolean; value?: Uint8Array }>((_, reject) => {
          const onAbort = () => reject(signal.reason ?? new Error("aborted"));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
      if (done || !value) break;
      const remaining = WEBHOOK_BODY_SNIPPET_BYTES - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
    }
  } catch {
    // Body read aborted or failed after status was already received.
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream already closed or aborted.
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

async function postJson(url: string, body: string, options: WebhookSendOptions = {}): Promise<PostedWebhook> {
  const destination = await resolvePinnedWebhookDestination(url, defaultWebhookUrlPolicy({
    ...options.urlPolicy,
    grandfatherStoredLanHttp: options.urlPolicy?.grandfatherStoredLanHttp ?? true,
  }));
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...webhookSignatureHeaders({
      deliveryId: options.deliveryId || "unknown",
      eventId: options.eventId || "unknown",
      event: options.event || "",
      rawBody: body,
      signingSecret: options.signingSecret,
      previousSigningSecret: options.previousSigningSecret,
    }),
  };
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  const dispatcher = pinnedDispatcher(destination);
  const signal = AbortSignal.timeout(options.timeoutMs ?? 4000);
  try {
    const res = await undiciFetch(destination.url, {
      method: "POST",
      headers,
      body,
      signal,
      redirect: "manual",
      ...(dispatcher ? { dispatcher } : {}),
    });
    const snippet = await readBoundedSnippet(res.body, signal);
    return {
      ok: res.ok,
      status: res.status,
      snippet,
    };
  } finally {
    dispatcher?.destroy();
  }
}

export async function postWebhookJson(
  url: string,
  bearer: string,
  body: string,
  timeoutMs = 8000,
  extra: Omit<WebhookSendOptions, "bearer" | "timeoutMs"> = {},
): Promise<WebhookAttemptResult> {
  const started = Date.now();
  try {
    const res = await postJson(url, body, { ...extra, bearer, timeoutMs });
    const latencyMs = Date.now() - started;
    return {
      ok: res.ok,
      status: res.status,
      latencyMs,
      text: `Webhook responded with HTTP ${res.status} in ${latencyMs}ms.`,
      bodySnippet: res.snippet,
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
    await sleep(backoffWithJitter(attempt, retryBaseMs));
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
  eventId?: string;
}

export type DeliveryLogger = {
  begin(input: DeliveryLogInput): Promise<string>;
  recordAttempt(id: string, result: WebhookAttemptResult, attemptCount: number): Promise<void>;
};

function withDeliveryIds(payload: unknown, deliveryId: string, eventId: string): Record<string, unknown> {
  const base: Record<string, unknown> =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? { ...(payload as Record<string, unknown>) }
      : { value: payload };
  base.delivery_id = deliveryId;
  base.event_id = eventId;
  return base;
}

export async function dispatchNoteWebhooks(
  notice: NoteNotice,
  targets: WebhookTarget[],
  logger?: DeliveryLogger,
  retry?: WebhookRetryOptions,
): Promise<void> {
  const deduped = deduplicateTargets(targets);
  if (deduped.length === 0) return;
  const eventId = notice.id;
  await Promise.all(
    deduped.map(async (target) => {
      const payload = {
        id: notice.id,
        event: notice.event,
        title: notice.title,
        status: notice.status,
        for: notice.for,
        project: notice.project,
      };
      const deliveryId = logger
        ? await logger.begin({
            targetType: target.targetType ?? "global",
            targetId: target.targetId ?? "",
            targetName: target.targetName ?? "",
            targetUrl: target.url,
            event: notice.event,
            recordId: notice.id,
            payload,
            eventId,
          })
        : "";
      const bodyPayload = withDeliveryIds(payload, deliveryId || "none", eventId);
      const body = JSON.stringify(bodyPayload);
      await deliverWithRetry(
        () =>
          postWebhookJson(target.url, target.bearer, body, 4000, {
            signingSecret: target.signingSecret,
            deliveryId: deliveryId || undefined,
            eventId,
            event: notice.event,
          }),
        retry,
        async (result, attempt) => {
          if (logger && deliveryId) await logger.recordAttempt(deliveryId, result, attempt);
        },
      ).catch(() => undefined);
    }),
  );
}

export async function testWebhookEndpoint(
  url: string,
  bearer: string,
  extra: Omit<WebhookSendOptions, "bearer"> = {},
): Promise<{ ok: boolean; status?: number; text: string }> {
  const policy = defaultWebhookUrlPolicy(extra.urlPolicy);
  const normalized = normalizeHookUrl(url, { ...policy, grandfatherStoredLanHttp: policy.grandfatherStoredLanHttp ?? true });
  if (!normalized) {
    return { ok: false, text: webhookUrlError(policy) };
  }
  try {
    const res = await postJson(normalized, JSON.stringify({ test: true, source: "open-mcp" }), {
      ...extra,
      bearer,
    });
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
  extra: Omit<WebhookSendOptions, "bearer"> = {},
): Promise<{ ok: boolean; status?: number; latencyMs: number; text: string }> {
  return postWebhookJson(url, bearer, JSON.stringify(payload), extra.timeoutMs ?? 8000, extra);
}

export async function dispatchMemberWebhooks(
  deliveries: {
    url: string;
    bearer: string;
    signingSecret?: string;
    payload: MemberWebhookPayload;
    targetId?: string;
    targetName?: string;
  }[],
  logger?: DeliveryLogger,
  retry?: WebhookRetryOptions,
): Promise<void> {
  if (deliveries.length === 0) return;
  await Promise.all(
    deliveries.map(async (item) => {
      const eventId =
        typeof item.payload.record?.id === "string" && item.payload.record.id
          ? `${item.payload.event}:${item.payload.record.id}:${item.payload.timestamp}`
          : item.payload.timestamp;
      const deliveryId = logger
        ? await logger.begin({
            targetType: "member",
            targetId: item.targetId ?? item.payload.recipient.id,
            targetName: item.targetName ?? item.payload.recipient.name,
            targetUrl: item.url,
            event: item.payload.event,
            recordId: typeof item.payload.record?.id === "string" ? item.payload.record.id : "",
            payload: item.payload,
            eventId,
          })
        : "";
      const payload = {
        ...item.payload,
        delivery_id: deliveryId || "none",
        event_id: eventId,
      };
      await deliverWithRetry(
        () =>
          postMemberWebhook(item.url, item.bearer, payload, {
            signingSecret: item.signingSecret,
            deliveryId: deliveryId || undefined,
            eventId,
            event: item.payload.event,
          }),
        retry,
        async (result, attempt) => {
          if (logger && deliveryId) await logger.recordAttempt(deliveryId, result, attempt);
        },
      ).catch(() => undefined);
    }),
  );
}

export { WEBHOOK_DELIVERY_HEADER, WEBHOOK_EVENT_ID_HEADER, webhookUrlError };
