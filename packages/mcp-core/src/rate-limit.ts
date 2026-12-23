export interface RateLimiterOptions {
  maxAttempts?: number;
  windowMs?: number;
}

export class AuthRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly hits = new Map<string, number[]>();

  constructor(options: RateLimiterOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 20;
    this.windowMs = options.windowMs ?? 60_000;
  }

  private prune(ip: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (list.length === 0) {
      this.hits.delete(ip);
    } else {
      this.hits.set(ip, list);
    }
    return list;
  }

  isLimited(ip: string, now = Date.now()): boolean {
    const list = this.prune(ip, now);
    return list.length >= this.maxAttempts;
  }

  recordFailure(ip: string, now = Date.now()): { limited: boolean; remaining: number } {
    const list = this.prune(ip, now);
    list.push(now);
    this.hits.set(ip, list);
    return {
      limited: list.length >= this.maxAttempts,
      remaining: Math.max(0, this.maxAttempts - list.length),
    };
  }

  clear(ip: string): void {
    this.hits.delete(ip);
  }
}

export function clientIpFromRequest(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}
