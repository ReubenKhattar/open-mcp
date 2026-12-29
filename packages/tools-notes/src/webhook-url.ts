import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface WebhookUrlPolicy {
  allowLanHttp?: boolean;
  /** When true, already-stored private/LAN http URLs may still be delivered. */
  grandfatherStoredLanHttp?: boolean;
  /** When true, grandfathered LAN http targets are refused at send time. */
  revokeGrandfatheredLanHttp?: boolean;
}

export interface ResolvedWebhookAddress {
  address: string;
  family: 4 | 6;
}

export interface PinnedWebhookDestination {
  url: string;
  hostname: string;
  addresses: ResolvedWebhookAddress[];
}

export type WebhookLookup = (hostname: string) => Promise<ResolvedWebhookAddress[]>;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

let webhookLookup: WebhookLookup = defaultLookup;

async function defaultLookup(hostname: string): Promise<ResolvedWebhookAddress[]> {
  const records = await dnsLookup(hostname, { all: true });
  return records.map((record) => ({
    address: record.address,
    family: record.family === 6 ? 6 : 4,
  }));
}

export function setWebhookLookupForTests(lookup?: WebhookLookup): void {
  webhookLookup = lookup ?? defaultLookup;
}

export function parseWebhookUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  url.hash = "";
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url;
}

export function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export function canonicalizeIp(address: string): string {
  let host = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice("::ffff:".length);
    if (isIP(mapped) === 4) return mapped;
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
    if (hex) {
      const hi = Number.parseInt(hex[1], 16);
      const lo = Number.parseInt(hex[2], 16);
      return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    }
  }
  return host;
}

export function isBlockedWebhookIp(address: string): boolean {
  const ip = canonicalizeIp(address);
  const version = isIP(ip);
  if (version === 4) {
    const first = Number(ip.split(".")[0]);
    return first === 0;
  }
  if (version === 6) {
    return ip === "::" || ip === "0:0:0:0:0:0:0:0";
  }
  return false;
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = canonicalizeIp(hostname);
  if (LOOPBACK_HOSTS.has(host) || LOOPBACK_HOSTS.has(hostname.replace(/^\[|\]$/g, "").toLowerCase())) return true;
  if (host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  return host === "::1";
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const raw = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLoopbackHostname(raw)) return true;
  if (raw === "host.docker.internal") return true;
  if (raw.endsWith(".local")) return true;
  const ip = canonicalizeIp(raw);
  if (isBlockedWebhookIp(ip)) return false;
  const version = isIP(ip);
  if (version === 4) return isPrivateOrLocalIpv4(ip);
  if (version === 6) return isPrivateOrLocalIpv6(ip);
  return false;
}

export function isPrivateOrLocalIp(address: string): boolean {
  const ip = canonicalizeIp(address);
  if (isBlockedWebhookIp(ip)) return false;
  const version = isIP(ip);
  if (version === 4) return ip.startsWith("127.") || isPrivateOrLocalIpv4(ip);
  if (version === 6) return ip === "::1" || isPrivateOrLocalIpv6(ip);
  return false;
}

function isPrivateOrLocalIpv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 127) return true;
  return false;
}

function isPrivateOrLocalIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::1") return true;
  if (normalized.startsWith("fe80:")) return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  return false;
}

export function effectiveGrandfather(policy: WebhookUrlPolicy = {}): boolean {
  if (policy.revokeGrandfatheredLanHttp) return false;
  return Boolean(policy.grandfatherStoredLanHttp);
}

export function httpAllowedForHost(hostname: string, policy: WebhookUrlPolicy = {}): boolean {
  if (isBlockedWebhookIp(hostname) || isBlockedWebhookIp(canonicalizeIp(hostname))) return false;
  if (isLoopbackHostname(hostname)) return true;
  if (policy.allowLanHttp && isPrivateOrLocalHostname(hostname)) return true;
  if (effectiveGrandfather(policy) && isPrivateOrLocalHostname(hostname)) return true;
  return false;
}

export function isGrandfatheredLanHttpUrl(raw: string, policy: WebhookUrlPolicy = {}): boolean {
  if (policy.allowLanHttp || policy.revokeGrandfatheredLanHttp) return false;
  const url = parseWebhookUrl(raw);
  if (!url || url.protocol !== "http:") return false;
  const host = hostnameOf(url);
  if (isLoopbackHostname(host) || isBlockedWebhookIp(host)) return false;
  return isPrivateOrLocalHostname(host);
}

export function normalizeWebhookUrl(raw: string, policy: WebhookUrlPolicy = {}): string | null {
  const url = parseWebhookUrl(raw);
  if (!url) return null;
  const host = hostnameOf(url);
  if (isBlockedWebhookIp(host)) return null;
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && httpAllowedForHost(host, policy)) return url.toString();
  return null;
}

export function webhookUrlError(policy: WebhookUrlPolicy = {}): string {
  if (policy.allowLanHttp) {
    return "Invalid webhook URL (must be https://, or http:// for loopback/LAN/.local/host.docker.internal hosts)";
  }
  return "Invalid webhook URL (must be https:// or loopback http://; enable LAN http for private-network targets)";
}

function familyOf(address: string): 4 | 6 {
  return isIP(canonicalizeIp(address)) === 6 || isIP(address) === 6 ? 6 : 4;
}

export async function resolvePinnedWebhookDestination(
  rawUrl: string,
  policy: WebhookUrlPolicy = {},
): Promise<PinnedWebhookDestination> {
  const sendPolicy: WebhookUrlPolicy = {
    ...policy,
    grandfatherStoredLanHttp: effectiveGrandfather(policy),
  };
  const normalized = normalizeWebhookUrl(rawUrl, sendPolicy);
  if (!normalized) throw new Error(webhookUrlError(sendPolicy));
  const url = new URL(normalized);
  const host = hostnameOf(url);

  if (url.protocol === "https:" && !(isIP(host) || isIP(canonicalizeIp(host)))) {
    return { url: normalized, hostname: host, addresses: [] };
  }

  if (isIP(host) || isIP(canonicalizeIp(host))) {
    const address = canonicalizeIp(host);
    if (isBlockedWebhookIp(address)) {
      throw new Error("Refusing webhook to an unspecified or reserved address.");
    }
    if (url.protocol === "http:" && !httpAllowedForHost(address, sendPolicy) && !(sendPolicy.grandfatherStoredLanHttp && isPrivateOrLocalIp(address))) {
      throw new Error("Refusing plain-http webhook to a non-local address.");
    }
    return {
      url: normalized,
      hostname: host,
      addresses: [{ address: isIP(host) ? host : address, family: familyOf(host) }],
    };
  }

  let records: ResolvedWebhookAddress[] = [];
  try {
    records = await webhookLookup(host);
  } catch (err) {
    if (host.endsWith(".local") || host === "host.docker.internal" || isLoopbackHostname(host)) {
      return { url: normalized, hostname: host, addresses: [] };
    }
    throw new Error(
      err instanceof Error ? `Webhook DNS lookup failed: ${err.message}` : "Webhook DNS lookup failed.",
    );
  }
  if (records.length === 0) {
    throw new Error("Webhook DNS lookup returned no addresses.");
  }
  for (const record of records) {
    if (isBlockedWebhookIp(record.address)) {
      throw new Error("Refusing webhook after DNS resolved to an unspecified or reserved address.");
    }
    if (url.protocol !== "http:") continue;
    const local = isLoopbackHostname(record.address) || isPrivateOrLocalIp(record.address);
    if (!local) {
      throw new Error("Refusing plain-http webhook after DNS resolved to a public address.");
    }
    if (
      !sendPolicy.allowLanHttp &&
      !sendPolicy.grandfatherStoredLanHttp &&
      !isLoopbackHostname(record.address) &&
      !canonicalizeIp(record.address).startsWith("127.")
    ) {
      throw new Error("Refusing plain-http webhook to a LAN address because LAN http is disabled.");
    }
  }
  return { url: normalized, hostname: host, addresses: records };
}

export async function assertSafeWebhookDestination(
  rawUrl: string,
  policy: WebhookUrlPolicy = {},
): Promise<string> {
  const pinned = await resolvePinnedWebhookDestination(rawUrl, policy);
  return pinned.url;
}

export function envAllowsLanHttp(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.OPEN_MCP_ALLOW_LAN_HTTP ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function envRevokesGrandfatheredLanHttp(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.OPEN_MCP_REVOKE_GRANDFATHERED_LAN_HTTP ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}
