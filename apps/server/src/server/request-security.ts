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
  port?: string;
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

function defaultPort(https: boolean): string {
  return https ? "443" : "80";
}

function normalizePort(port: string | undefined, https: boolean): string {
  const value = (port ?? "").trim();
  if (!value || value === defaultPort(https)) return defaultPort(https);
  return value;
}

function portFromHostHeader(hostHeader: string | undefined): string {
  const raw = (hostHeader ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end === -1) return "";
    const rest = raw.slice(end + 1);
    return rest.startsWith(":") ? rest.slice(1) : "";
  }
  const colon = raw.lastIndexOf(":");
  if (colon > -1 && raw.indexOf(":") === colon) return raw.slice(colon + 1);
  return "";
}

const HOSTNAME_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]+(?:\.(?!-)[a-z0-9-]+)*\.?$/i;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function parseAllowedHostInput(value: string | undefined): AllowedOrigin | { error: string } {
  const raw = value ?? "";
  if (!raw) return { error: "Host is required." };
  if (raw !== raw.trim() || /\s/.test(raw)) {
    return { error: "Host cannot include whitespace." };
  }
  if (raw.includes("*")) return { error: "Wildcards are not allowed." };
  if (raw.includes("@")) return { error: "Host cannot include credentials." };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && !/^https?:\/\//i.test(raw)) {
    return { error: "Host must use http or https only." };
  }

  let hostPart = raw;
  let https: boolean | undefined;
  if (/^https?:\/\//i.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return { error: "Host is not a valid hostname or host:port." };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { error: "Host must use http or https only." };
    }
    if (parsed.username || parsed.password) return { error: "Host cannot include credentials." };
    if ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
      return { error: "Host cannot include a path, query, or fragment." };
    }
    https = parsed.protocol === "https:";
    hostPart = parsed.host;
  } else if (raw.includes("/") || raw.includes("?") || raw.includes("#")) {
    return { error: "Host cannot include a path, query, or fragment." };
  }

  const host = stripHostPort(hostPart);
  const port = portFromHostHeader(hostPart);
  if (!host) return { error: "Host is required." };
  const ipv6 = hostPart.startsWith("[");
  if (!ipv6 && !HOSTNAME_RE.test(host) && !IPV4_RE.test(host) && host !== "localhost") {
    return { error: "Host must be a hostname or host:port." };
  }
  if (port && !/^\d{1,5}$/.test(port)) return { error: "Host port is invalid." };
  const resolvedHttps = https ?? defaultHttpsForHost(host);
  const normalizedPort = port ? normalizePort(port, resolvedHttps) : undefined;
  return normalizedPort && normalizedPort !== defaultPort(resolvedHttps)
    ? { host, https: resolvedHttps, port: normalizedPort }
    : { host, https: resolvedHttps };
}

export function hostnameFromUrl(value: string | undefined): AllowedOrigin | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  try {
    const url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    if (!url.hostname) return null;
    const host = stripHostPort(url.hostname);
    const https = hasScheme ? url.protocol === "https:" : defaultHttpsForHost(host);
    const port = url.port ? normalizePort(url.port, https) : undefined;
    return port && port !== defaultPort(https) ? { host, https, port } : { host, https };
  } catch {
    const host = stripHostPort(trimmed);
    const https = defaultHttpsForHost(host);
    const port = portFromHostHeader(trimmed);
    return port && normalizePort(port, https) !== defaultPort(https)
      ? { host, https, port: normalizePort(port, https) }
      : { host, https };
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
      if (item.port) existing.port = item.port;
      return;
    }
    out.push(item.port ? { host: item.host, https: item.https, port: item.port } : { host: item.host, https: item.https });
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

export function secFetchSiteAllowed(header: string | undefined): boolean {
  const value = header?.trim().toLowerCase();
  if (!value) return true;
  return value === "same-origin" || value === "same-site" || value === "none";
}

export function originMatchesRequestHost(
  originHeader: string | undefined,
  requestHost: string | undefined,
  options: { pendingUpgrade?: boolean } = {},
): boolean {
  const origin = originHeader?.trim();
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const originHttps = parsed.protocol === "https:";
  const originHost = stripHostPort(parsed.hostname);
  const host = stripHostPort(requestHost);
  if (!originHost || originHost !== host) return false;
  if (options.pendingUpgrade && !isLoopbackHost(host) && !originHttps) return false;
  const originPort = normalizePort(parsed.port, originHttps);
  const requestPort = portFromHostHeader(requestHost);
  const expectedPort = requestPort ? normalizePort(requestPort, originHttps) : defaultPort(originHttps);
  return originPort === expectedPort;
}

export function originAllowed(originHeader: string | undefined, requestHost: string | undefined, allowed: AllowedOrigin[]): boolean {
  if (!originMatchesRequestHost(originHeader, requestHost)) return false;
  const parsed = new URL(originHeader!.trim());
  const originHttps = parsed.protocol === "https:";
  const originHost = stripHostPort(parsed.hostname);
  const registered = allowedOriginForHost(originHost, allowed);
  if (!registered) return false;
  // Loopback reached over http must keep working even when a saved Public URL recorded https.
  // An https Origin against an http loopback registration stays rejected.
  if (originHttps !== registered.https) {
    const loopbackHttpRecovery = isLoopbackHost(originHost) && registered.https && !originHttps;
    if (!loopbackHttpRecovery) return false;
  }
  const originPort = normalizePort(parsed.port, originHttps);
  const requestPort = portFromHostHeader(requestHost);
  const registeredPort = registered.port
    ? normalizePort(registered.port, registered.https)
    : requestPort
      ? normalizePort(requestPort, registered.https)
      : defaultPort(registered.https);
  return originPort === registeredPort;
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
  socketAddress = "",
): string {
  if (trustProxy && isLoopbackAddress(socketAddress)) {
    const forwarded = header("x-forwarded-host")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return header("host") ?? "";
}

export function normalizeAllowedHost(host: string): string {
  return normalizeBindHost(stripHostPort(host)).toLowerCase();
}
