/**
 * lib/sseLimits.ts — per-IP and global concurrent SSE connection caps plus a
 * connection-rate policy (issue #1864).
 *
 * Shared by the Next.js proxy (app/api/indexer/stream/route.ts) and the
 * indexer (packages/indexer/src/server.ts handleStream). Counters are
 * released exactly once per connection via the returned release() closure so
 * they can never leak.
 */

export interface SseLimitOptions {
  /** Max concurrent connections per client IP. */
  perIpMax: number;
  /** Max concurrent connections across all clients. */
  globalMax: number;
  /** Max new connections per IP within `rateWindowMs`. */
  rateMax: number;
  /** Sliding window for the connection-rate policy. */
  rateWindowMs: number;
}

export type SseLimitResult =
  | { ok: true; release: () => void }
  | { ok: false; status: 429 | 503; retryAfterSeconds: number; reason: string };

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function sseLimitOptionsFromEnv(): SseLimitOptions {
  return {
    perIpMax: envInt('SSE_MAX_CONNECTIONS_PER_IP', 5),
    globalMax: envInt('SSE_MAX_CONNECTIONS_GLOBAL', 500),
    rateMax: envInt('SSE_CONNECT_RATE_MAX', 20),
    rateWindowMs: envInt('SSE_CONNECT_RATE_WINDOW_MS', 60_000),
  };
}

export class SseConnectionLimiter {
  private readonly opts: SseLimitOptions;
  private readonly perIp = new Map<string, number>();
  private readonly rate = new Map<string, number[]>();
  private global = 0;

  constructor(opts: SseLimitOptions) {
    this.opts = opts;
  }

  /** Current number of live connections (all IPs). */
  get activeCount(): number {
    return this.global;
  }

  /** Current number of live connections for one IP. */
  activeForIp(ip: string): number {
    return this.perIp.get(ip) ?? 0;
  }

  /**
   * Attempt to open a connection for `ip`. On success the caller MUST call
   * `release()` exactly once when the connection closes.
   */
  acquire(ip: string, now: number = Date.now()): SseLimitResult {
    const key = ip || 'unknown';

    // Connection-rate policy (sliding window).
    const windowStart = now - this.opts.rateWindowMs;
    const hits = (this.rate.get(key) ?? []).filter((t) => t > windowStart);
    if (hits.length >= this.opts.rateMax) {
      this.rate.set(key, hits);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((hits[0] + this.opts.rateWindowMs - now) / 1000),
      );
      return {
        ok: false,
        status: 429,
        retryAfterSeconds,
        reason: 'Too many SSE connection attempts',
      };
    }

    // Per-IP concurrent cap.
    const ipCount = this.perIp.get(key) ?? 0;
    if (ipCount >= this.opts.perIpMax) {
      return {
        ok: false,
        status: 429,
        retryAfterSeconds: 5,
        reason: 'Too many concurrent SSE connections from this IP',
      };
    }

    // Global concurrent cap.
    if (this.global >= this.opts.globalMax) {
      return {
        ok: false,
        status: 503,
        retryAfterSeconds: 5,
        reason: 'SSE connection capacity reached',
      };
    }

    hits.push(now);
    this.rate.set(key, hits);
    this.perIp.set(key, ipCount + 1);
    this.global += 1;

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.global = Math.max(0, this.global - 1);
      const next = (this.perIp.get(key) ?? 1) - 1;
      if (next <= 0) this.perIp.delete(key);
      else this.perIp.set(key, next);
    };

    return { ok: true, release };
  }
}

/** Best-effort client IP from proxy headers. */
export function clientIpFromHeaders(headers: {
  get(name: string): string | null;
}): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return headers.get('x-real-ip')?.trim() || 'unknown';
}

// Process-wide limiter used by the Next.js proxy route.
let proxyLimiter: SseConnectionLimiter | null = null;

export function getProxySseLimiter(): SseConnectionLimiter {
  if (!proxyLimiter) {
    proxyLimiter = new SseConnectionLimiter(sseLimitOptionsFromEnv());
  }
  return proxyLimiter;
}
