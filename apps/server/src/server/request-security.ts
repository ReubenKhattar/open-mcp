import { isLoopbackHost, normalizeBindHost } from "./config.js";

export const PROXY_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "tailscale-user-login",
  "tailscale-user-name",
  "tailscale-user-profile-pic",
  "tailscale-headers-info",
] as const;

export interface AllowedOrigin {
  host: string;
  https: boolean;
}

export function stripHostPort(hostHeader: string | undefined): string {
  const raw = (hostHeader ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end === -1 ? raw : raw.slice(1, end);
  }
  const colon = raw.lastIndexOf(":");
  if (colon > -1 && raw.indexOf(":") === colon) return raw.slice(0, colon);
  return raw;
}

function defaultHttpsForHost(host: string): boolean {
  return !isLoopbackHost(host) && host !== "host.docker.internal";
}

export function hostnameFromUrl(value: string | undefined): { host: string; https: boolean } | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  try {
    const url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    if (!url.hostname) return null;
    const host = stripHostPort(url.hostname);
    if (hasScheme) return { host, https: url.protocol === "https:" };
    return { host, https: defaultHttpsForHost(host) };
  } catch {
    const host = stripHostPort(trimmed);
    return { host, https: defaultHttpsForHost(host) };
  }
}

export function isLoopbackAddress(address: string | undefined): boolean {
  const value = (address ?? "").trim().toLowerCase().replace(/^::ffff:/, "");
  return value === "127.0.0.1" || value === "::1" || value === "localhost" || value === "0:0:0:0:0:0:0:1";
}

export function hasProxyHeaders(header: (name: string) => string | undefined): boolean {
  return PROXY_HEADERS.some((name) => Boolean(header(name)?.trim()));
}

export function isLocalRequest(input: {
  socketAddress: string;
  hostHeader: string | undefined;
  header: (name: string) => string | undefined;
}): boolean {
  if (!isLoopbackAddress(input.socketAddress)) return false;
  if (!isLoopbackHost(stripHostPort(input.hostHeader))) return false;
  if (hasProxyHeaders(input.header)) return false;
  return true;
}

export function parseAllowedHostList(value: string | undefined): AllowedOrigin[] {
  return String(value ?? "")
    .split(",")
    .map((part) => hostnameFromUrl(part.trim()))
    .filter((item): item is AllowedOrigin => Boolean(item?.host));
}

export function buildAllowedOrigins(input: {
  publicUrl?: string;
  allowedHostsEnv?: string;
  persisted?: AllowedOrigin[];
}): AllowedOrigin[] {
  const out: AllowedOrigin[] = [
    { host: "127.0.0.1", https: false },
    { host: "localhost", https: false },
    { host: "::1", https: false },
    { host: "host.docker.internal", https: false },
  ];
  const add = (item: AllowedOrigin | null) => {
    if (!item?.host) return;
    const existing = out.find((row) => row.host === item.host);
    if (existing) {
      existing.https = existing.https || item.https;
      return;
    }
    out.push({ host: item.host, https: item.https });
  };
  add(hostnameFromUrl(input.publicUrl));
  for (const item of parseAllowedHostList(input.allowedHostsEnv)) add(item);
  for (const item of input.persisted ?? []) add({ host: item.host.toLowerCase(), https: item.https });
  return out;
}

export function allowedOriginForHost(hostHeader: string | undefined, allowed: AllowedOrigin[]): AllowedOrigin | null {
  const host = stripHostPort(hostHeader);
  if (!host) return null;
  return allowed.find((item) => item.host === host) ?? null;
}

export function originAllowed(originHeader: string | undefined, requestHost: string | undefined, allowed: AllowedOrigin[]): boolean {
  const origin = originHeader?.trim();
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const originHost = stripHostPort(parsed.hostname);
  const host = stripHostPort(requestHost);
  if (!originHost || originHost !== host) return false;
  return Boolean(allowedOriginForHost(originHost, allowed));
}

export function cookieShouldBeSecure(
  hostHeader: string | undefined,
  allowed: AllowedOrigin[],
  options: { allowUnlistedHost?: boolean } = {},
): boolean {
  const listed = allowedOriginForHost(hostHeader, allowed);
  if (listed) return listed.https;
  if (!options.allowUnlistedHost) return false;
  const host = stripHostPort(hostHeader);
  return Boolean(host) && defaultHttpsForHost(host);
}

export function hasRegisteredPublicHost(input: {
  publicUrl?: string;
  allowedHostsEnv?: string;
  persisted?: AllowedOrigin[];
}): boolean {
  const hosts = [
    hostnameFromUrl(input.publicUrl),
    ...parseAllowedHostList(input.allowedHostsEnv),
    ...(input.persisted ?? []),
  ];
  return hosts.some((item) => Boolean(item?.host) && item!.host !== "host.docker.internal" && !isLoopbackHost(item!.host));
}

export function requestHostHeader(
  header: (name: string) => string | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const forwarded = header("x-forwarded-host")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return header("host") ?? "";
}

export function normalizeAllowedHost(host: string): string {
  return normalizeBindHost(stripHostPort(host)).toLowerCase();
}
