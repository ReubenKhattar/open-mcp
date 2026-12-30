import { getConnInfo } from "@hono/node-server/conninfo";

export interface AdminRateLimitOptions {
  perIpMaxFailures: number;
  globalMaxFailures: number;
  windowMs: number;
}

export class AdminAuthLimiter {
  private readonly perIpMaxFailures: number;
  private readonly globalMaxFailures: number;
  private readonly windowMs: number;
  private readonly perIp = new Map<string, number[]>();
  private global: number[] = [];

  constructor(options: AdminRateLimitOptions) {
    this.perIpMaxFailures = options.perIpMaxFailures;
    this.globalMaxFailures = options.globalMaxFailures;
    this.windowMs = options.windowMs;
  }

  private prune(list: number[], now: number): number[] {
    const cutoff = now - this.windowMs;
    return list.filter((ts) => ts > cutoff);
  }

  retryAfterSec(now = Date.now()): number {
    const oldest = this.global[0] ?? now;
    return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
  }

  isLimited(ip: string, now = Date.now()): boolean {
    this.global = this.prune(this.global, now);
    const hits = this.prune(this.perIp.get(ip) ?? [], now);
    if (hits.length === 0) this.perIp.delete(ip);
    else this.perIp.set(ip, hits);
    return hits.length >= this.perIpMaxFailures || this.global.length >= this.globalMaxFailures;
  }

  recordFailure(ip: string, now = Date.now()): void {
    this.global = this.prune(this.global, now);
    this.global.push(now);
    const hits = this.prune(this.perIp.get(ip) ?? [], now);
    hits.push(now);
    this.perIp.set(ip, hits);
  }
}

export function socketRemoteAddress(c: { env?: unknown; req: { raw: Request } }): string {
  try {
    const address = getConnInfo(c as never).remote.address?.trim();
    if (address) return address;
  } catch {
    // In-process requests have no socket.
  }
  const raw = c.req.raw as Request & { socket?: { remoteAddress?: string } };
  const socketAddress = raw.socket?.remoteAddress?.trim();
  return socketAddress || "unknown";
}

function isLoopbackPeer(address: string): boolean {
  const value = address.trim().toLowerCase().replace(/^::ffff:/, "");
  return value === "127.0.0.1" || value === "::1" || value === "localhost" || value === "0:0:0:0:0:0:0:1";
}

export function adminClientIp(
  c: { env?: unknown; req: { raw: Request; header(name: string): string | undefined } },
  trustProxy: boolean,
): string {
  const socket = socketRemoteAddress(c);
  // Forwarded identity is trusted only from a loopback proxy such as Tailscale Serve.
  if (trustProxy && isLoopbackPeer(socket)) {
    const login = c.req.header("tailscale-user-login")?.trim();
    if (login) return `tailscale:${login}`;
    const forwarded = c.req.header("x-forwarded-for") ?? "";
    const hops = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    const rightmost = hops.at(-1);
    if (rightmost) return rightmost;
  }
  return socket;
}

export function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}
