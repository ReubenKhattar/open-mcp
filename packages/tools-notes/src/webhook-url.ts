import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface WebhookUrlPolicy {
  allowLanHttp?: boolean;
  /** When true, already-stored private/LAN http URLs may still be delivered. */
  grandfatherStoredLanHttp?: boolean;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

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

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.endsWith(".localhost")) return true;
  const ip = stripMappedIpv4(host);
  if (isIP(ip) === 4) return ip.startsWith("127.");
  return ip === "::1";
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLoopbackHostname(host)) return true;
  if (host === "host.docker.internal") return true;
  if (host.endsWith(".local")) return true;
  const ip = stripMappedIpv4(host);
  const version = isIP(ip);
  if (version === 4) return isPrivateOrLocalIpv4(ip);
  if (version === 6) return isPrivateOrLocalIpv6(ip);
  return false;
}

export function isPrivateOrLocalIp(address: string): boolean {
  const ip = stripMappedIpv4(address.replace(/^\[|\]$/g, "").toLowerCase());
  const version = isIP(ip);
  if (version === 4) return ip.startsWith("127.") || isPrivateOrLocalIpv4(ip);
  if (version === 6) return ip === "::1" || isPrivateOrLocalIpv6(ip);
  return false;
}

function stripMappedIpv4(host: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
  return mapped ? mapped[1] : host;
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

export function httpAllowedForHost(hostname: string, policy: WebhookUrlPolicy = {}): boolean {
  if (isLoopbackHostname(hostname)) return true;
  if (policy.allowLanHttp && isPrivateOrLocalHostname(hostname)) return true;
  if (policy.grandfatherStoredLanHttp && isPrivateOrLocalHostname(hostname)) return true;
  return false;
}

export function normalizeWebhookUrl(raw: string, policy: WebhookUrlPolicy = {}): string | null {
  const url = parseWebhookUrl(raw);
  if (!url) return null;
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && httpAllowedForHost(hostnameOf(url), policy)) return url.toString();
  return null;
}

export function webhookUrlError(policy: WebhookUrlPolicy = {}): string {
  if (policy.allowLanHttp) {
    return "Invalid webhook URL (must be https://, or http:// for loopback/LAN/.local/host.docker.internal hosts)";
  }
  return "Invalid webhook URL (must be https:// or loopback http://; enable LAN http for private-network targets)";
}

export async function assertSafeWebhookDestination(
  rawUrl: string,
  policy: WebhookUrlPolicy = {},
): Promise<string> {
  const normalized = normalizeWebhookUrl(rawUrl, policy);
  if (!normalized) throw new Error(webhookUrlError(policy));
  const url = new URL(normalized);
  if (url.protocol !== "http:") return normalized;

  const host = hostnameOf(url);
  if (isIP(host)) {
    if (!httpAllowedForHost(host, policy) && !(policy.grandfatherStoredLanHttp && isPrivateOrLocalIp(host))) {
      throw new Error("Refusing plain-http webhook to a non-local address.");
    }
    return normalized;
  }

  let records: { address: string }[] = [];
  try {
    records = await lookup(host, { all: true });
  } catch (err) {
    if (host.endsWith(".local") || host === "host.docker.internal" || isLoopbackHostname(host)) {
      return normalized;
    }
    throw new Error(
      err instanceof Error ? `Webhook DNS lookup failed: ${err.message}` : "Webhook DNS lookup failed.",
    );
  }
  if (records.length === 0) {
    throw new Error("Webhook DNS lookup returned no addresses.");
  }
  for (const record of records) {
    const local = isLoopbackHostname(record.address) || isPrivateOrLocalIp(record.address);
    if (!local) {
      throw new Error("Refusing plain-http webhook after DNS resolved to a public address.");
    }
    if (!policy.allowLanHttp && !policy.grandfatherStoredLanHttp && !isLoopbackHostname(record.address) && !record.address.startsWith("127.")) {
      throw new Error("Refusing plain-http webhook to a LAN address because LAN http is disabled.");
    }
  }
  return normalized;
}

export function envAllowsLanHttp(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.OPEN_MCP_ALLOW_LAN_HTTP ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}
