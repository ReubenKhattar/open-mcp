import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const WEBHOOK_TIMESTAMP_HEADER = "X-Open-MCP-Timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "X-Open-MCP-Signature";
export const WEBHOOK_SIGNATURE_PREVIOUS_HEADER = "X-Open-MCP-Signature-Previous";
export const WEBHOOK_DELIVERY_HEADER = "X-Open-MCP-Delivery";
export const WEBHOOK_EVENT_ID_HEADER = "X-Open-MCP-Event-Id";
export const WEBHOOK_EVENT_HEADER = "X-Open-MCP-Event";
export const DEFAULT_SIGNATURE_WINDOW_SEC = 300;
export const SIGNING_SECRET_OVERLAP_MS = 24 * 60 * 60 * 1000;

export function generateSigningSecret(): string {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

export function signWebhookBody(secret: string, timestamp: string, rawBody: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
  return `sha256=${digest}`;
}

export function parseSignatureHeader(header: string | undefined | null): string {
  const raw = String(header ?? "").trim();
  const match = /^sha256=([0-9a-f]+)$/i.exec(raw);
  return match ? match[1].toLowerCase() : "";
}

export function verifyWebhookSignature(input: {
  secret: string;
  timestamp: string;
  rawBody: string;
  signature: string;
  nowSec?: number;
  windowSec?: number;
}): boolean {
  const secret = input.secret.trim();
  const timestamp = String(input.timestamp ?? "").trim();
  if (!secret || !timestamp) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  const windowSec = input.windowSec ?? DEFAULT_SIGNATURE_WINDOW_SEC;
  if (Math.abs(nowSec - ts) > windowSec) return false;
  const expected = signWebhookBody(secret, timestamp, input.rawBody);
  const provided = String(input.signature ?? "").trim();
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function webhookSignatureHeaders(input: {
  deliveryId: string;
  eventId: string;
  event: string;
  rawBody: string;
  signingSecret?: string;
  previousSigningSecret?: string;
  timestampSec?: number;
}): Record<string, string> {
  const headers: Record<string, string> = {
    [WEBHOOK_DELIVERY_HEADER]: input.deliveryId,
    [WEBHOOK_EVENT_ID_HEADER]: input.eventId,
    [WEBHOOK_EVENT_HEADER]: input.event,
  };
  const secret = input.signingSecret?.trim() ?? "";
  const previous = input.previousSigningSecret?.trim() ?? "";
  if (!secret && !previous) return headers;
  const timestamp = String(input.timestampSec ?? Math.floor(Date.now() / 1000));
  headers[WEBHOOK_TIMESTAMP_HEADER] = timestamp;
  if (secret) headers[WEBHOOK_SIGNATURE_HEADER] = signWebhookBody(secret, timestamp, input.rawBody);
  if (previous) headers[WEBHOOK_SIGNATURE_PREVIOUS_HEADER] = signWebhookBody(previous, timestamp, input.rawBody);
  return headers;
}

export function verifyWebhookSignatureHeaders(input: {
  secrets: string[];
  timestamp: string;
  rawBody: string;
  signature?: string;
  previousSignature?: string;
  nowSec?: number;
  windowSec?: number;
}): boolean {
  const secrets = input.secrets.map((item) => item.trim()).filter(Boolean);
  if (secrets.length === 0) return false;
  const candidates = [input.signature, input.previousSignature].map((item) => String(item ?? "").trim()).filter(Boolean);
  if (candidates.length === 0) return false;
  return secrets.some((secret) =>
    candidates.some((signature) =>
      verifyWebhookSignature({
        secret,
        timestamp: input.timestamp,
        rawBody: input.rawBody,
        signature,
        nowSec: input.nowSec,
        windowSec: input.windowSec,
      }),
    ),
  );
}

export function signingOverlapActive(rotatedAt: string | Date | null | undefined, nowMs = Date.now()): boolean {
  if (!rotatedAt) return false;
  const at = rotatedAt instanceof Date ? rotatedAt.getTime() : Date.parse(String(rotatedAt));
  if (!Number.isFinite(at)) return false;
  return nowMs - at < SIGNING_SECRET_OVERLAP_MS;
}
