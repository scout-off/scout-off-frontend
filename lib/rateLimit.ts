import { Redis } from '@upstash/redis';
import type { NextRequest } from 'next/server';
import { hashIdentifier } from './logHash';
import { logStructured } from './structuredLogger';

/**
 * Shared rate limiter used by API routes that need per-IP throttling.
 *
 * Supports two algorithms:
 *   - 'fixed'   (default): fixed-window counter. Simple, allows up to 2× limit
 *                          at window boundaries.
 *   - 'sliding': sliding-window counter (two adjacent fixed windows blended by
 *                elapsed time). Bounds the burst to roughly `limit` at all times.
 *                Used for auth and contact routes where tighter control matters.
 *
 * Algorithm (sliding window counter):
 *   estimated = count(current) + count(previous) × (1 − elapsedInCurrent / windowMs)
 *   Reject if estimated >= limit.
 *
 * Why this file exists (issue #658): both routes used to keep their own
 * module-level `Map<string, ...>` as rate-limit state. On Vercel-style
 * serverless deployments, each warm function instance gets its own copy of
 * that module state. A client hammering the endpoint gets load-balanced
 * across N instances, each independently allowing up to `limit` requests —
 * so the *effective* limit becomes `limit * N`, not `limit`. That's a real
 * abuse-protection gap. The fix: back the counter with Upstash Redis when
 * it's configured, so every instance increments the same counter.
 */

/**
 * Behaviour when the shared rate-limit store (Upstash Redis) is unavailable —
 * either unconfigured in production or erroring / timing out at runtime
 * (issue #1831):
 * - `'fail-closed'`: deny the request (`unavailable: true`, HTTP 503 with
 *   `Retry-After` and `ApiErrorCode.RATE_LIMIT_UNAVAILABLE`). Used for
 *   security-critical routes (auth, contact vault, admin, data deletion/export).
 * - `'degrade'`: fall back to a stricter process-local in-memory limiter
 *   (`degradedLimit ?? max(1, floor(limit / 4))`) so abusive bursts stay
 *   bounded per instance without hard-failing writes.
 * - `'fail-open'`: allow non-sensitive read/telemetry routes to keep serving.
 */
export type OnStoreUnavailable = 'fail-open' | 'fail-closed' | 'degrade';

export interface RateLimitOptions {
  /** Max requests allowed per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /**
   * Rate-limiting algorithm.
   * - 'fixed'  (default): simple fixed-window counter. Allows up to 2× at boundary.
   * - 'sliding': sliding-window counter. Bounds burst to ~limit at all times.
   */
  algorithm?: 'fixed' | 'sliding';
  /**
   * Behaviour when Redis is unconfigured in production or fails at runtime
   * (issue #1831). Takes precedence over legacy `onStoreError` when set.
   */
  onStoreUnavailable?: OnStoreUnavailable;
  /**
   * Optional stricter per-instance limit used when `onStoreUnavailable` is
   * `'degrade'`. Defaults to `Math.max(1, Math.floor(limit / 4))`.
   */
  degradedLimit?: number;
  /**
   * Optional timeout in milliseconds for a single Redis store call before it
   * counts as a failure and trips the circuit breaker. Defaults to
   * `STORE_TIMEOUT_MS`.
   */
  storeTimeoutMs?: number;
  /**
   * Legacy per-call runtime store error mode (issue #1699). Kept for
   * backwards compatibility; new policies should set `onStoreUnavailable`.
   */
  onStoreError?: 'allow' | 'deny' | 'local';
}

export interface RateLimitResult {
  limited: boolean;
  /** Only set when `limited` is true. Seconds until the caller may retry. */
  retryAfterSec?: number;
  /**
   * True when the request was denied because `onStoreUnavailable: 'fail-closed'`
   * triggered while the shared rate-limit store was unavailable (maps to HTTP 503).
   */
  unavailable?: boolean;
}

export interface RateLimiterHealth {
  status: 'ok' | 'degraded';
  mode: 'redis' | 'memory';
  redisConfigured: boolean;
  circuitBreakerOpen: boolean;
  consecutiveFailures: number;
  storeErrorCount: number;
  reason?: string;
}

interface FixedIncrementResult {
  count: number;
  ttlMs: number;
}

interface SlidingIncrementResult {
  currentCount: number;
  prevCount: number;
  elapsedMs: number;
  windowMs: number;
}

interface RateLimitStore {
  /**
   * Increment the counter for `key` using fixed-window semantics, creating a
   * new window if none is active, and report the post-increment count plus how
   * much of the current window remains.
   */
  increment(
    key: string,
    windowMs: number,
  ): Promise<{ count: number; ttlMs: number }>;
}

// ── In-memory store (dev/test fallback) ─────────────────────────────────────

type RateEntry = { count: number; resetAt: number };

/** Hard cap on tracked keys; the oldest (first-inserted) key is dropped past it. */
export const IN_MEMORY_MAX_ENTRIES = 10_000;
/** Expired entries are swept every this many increments (no timers, so nothing is kept alive). */
export const IN_MEMORY_SWEEP_EVERY = 1_000;

class InMemoryStore implements RateLimitStore {
  private map = new Map<string, RateEntry>();
  private callsSinceSweep = 0;

  get size() {
    return this.map.size;
  }

  private sweep(now: number) {
    for (const [key, entry] of this.map) {
      if (now >= entry.resetAt) this.map.delete(key);
    }
  }

  async increment(
    key: string,
    windowMs: number,
  ): Promise<FixedIncrementResult> {
    const now = Date.now();

    if (++this.callsSinceSweep >= IN_MEMORY_SWEEP_EVERY) {
      this.callsSinceSweep = 0;
      this.sweep(now);
    }

    const entry = this.map.get(key);

    if (!entry || now >= entry.resetAt) {
      const resetAt = now + windowMs;
      // Delete first so a renewed key moves to the end of insertion order.
      this.map.delete(key);
      this.map.set(key, { count: 1, resetAt });
      if (this.map.size > IN_MEMORY_MAX_ENTRIES) {
        const oldest = this.map.keys().next().value;
        if (oldest !== undefined) this.map.delete(oldest);
      }
      return { count: 1, ttlMs: windowMs };
    }

    entry.count += 1;
    return { count: entry.count, ttlMs: entry.resetAt - now };
  }

  async incrementSliding(
    key: string,
    windowMs: number,
  ): Promise<SlidingIncrementResult> {
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const prevWindowStart = windowStart - windowMs;
    const elapsedMs = now - windowStart;

    const currentKey = `${key}:${windowStart}`;
    const prevKey = `${key}:${prevWindowStart}`;

    const prevEntry = this.map.get(prevKey);
    const prevCount =
      prevEntry && now < prevEntry.resetAt ? prevEntry.count : 0;

    const currentEntry = this.map.get(currentKey);
    let currentCount: number;
    if (!currentEntry || now >= currentEntry.resetAt) {
      this.map.set(currentKey, { count: 1, resetAt: windowStart + windowMs });
      currentCount = 1;
    } else {
      currentEntry.count += 1;
      currentCount = currentEntry.count;
    }

    // Clean up old entries periodically to avoid unbounded memory growth.
    if (Math.random() < 0.01) {
      for (const [k, v] of this.map.entries()) {
        if (now >= v.resetAt + windowMs) {
          this.map.delete(k);
        }
      }
    }

    return { currentCount, prevCount, elapsedMs, windowMs };
  }
}

// ── Redis store (production / shared across instances) ─────────────────────

// Lua script for atomic sliding-window increment.
// Increments the current-window key (setting a 2× TTL so it outlives the
// window overlap), reads the previous-window key, and returns
// [currentCount, prevCount] in a single round trip.
const SLIDING_WINDOW_LUA = `
local curr_key = KEYS[1]
local prev_key = KEYS[2]
local ttl = tonumber(ARGV[1])

local curr = redis.call('INCR', curr_key)
if curr == 1 then
  redis.call('EXPIRE', curr_key, ttl)
end

local prev = tonumber(redis.call('GET', prev_key)) or 0

return {curr, prev}
`;

class RedisStore implements RateLimitStore {
  constructor(private redis: Redis) {}

  /**
   * Lua script that atomically INCRs the key and sets the EXPIRE TTL on the
   * first hit in a window (issue #1493). Running INCR + EXPIRE as a single
   * Redis EVAL means the serverless process can't die between the two
   * commands and leave a key with no TTL — which would rate-limit that
   * client forever. Returns `{ count, ttlSec }` so the caller can derive
   * the remaining window.
   *
   * KEYS[1] = rate-limit key
   * ARGV[1] = window length in seconds
   */
  private static readonly INCR_EXPIRE_SCRIPT = `local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  return { count, tonumber(ARGV[1]) }
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  return { count, tonumber(ARGV[1]) }
end
return { count, math.floor(ttl / 1000) }`;

  async increment(key: string, windowMs: number) {
    // Fixed-window counter: INCR the key, and on the first hit in a window
    // set an EXPIRE so it resets after `windowMs`.
    //
    // Tradeoff vs. a sliding window: fixed windows allow up to 2x `limit`
    // requests across a window boundary. For per-IP abuse protection on
    // bulk-upload and search routes that level of precision is acceptable;
    // auth routes use the sliding algorithm instead.
    const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
    const result = await this.redis.eval(
      RedisStore.INCR_EXPIRE_SCRIPT,
      [key],
      [String(windowSec)],
    );
    // eval returns [count, ttlSec] — coerce the JSON values to numbers.
    const arr = result as unknown[];
    const count = Number(arr[0]);
    const ttlSec = Number(arr[1]);
    const ttlMs = ttlSec > 0 ? ttlSec * 1000 : windowMs;
    return { count, ttlMs };
  }

  async incrementSliding(
    key: string,
    windowMs: number,
  ): Promise<SlidingIncrementResult> {
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const prevWindowStart = windowStart - windowMs;
    const elapsedMs = now - windowStart;

    const currentKey = `${key}:${windowStart}`;
    const prevKey = `${key}:${prevWindowStart}`;
    // TTL = 2× window so both windows remain readable during the overlap
    const ttlSec = Math.max(1, Math.ceil((windowMs * 2) / 1000));

    const result = await this.redis.eval<string[], [number, number]>(
      SLIDING_WINDOW_LUA,
      [currentKey, prevKey],
      [String(ttlSec)],
    );

    const currentCount = result[0];
    const prevCount = result[1] ?? 0;

    return { currentCount, prevCount, elapsedMs, windowMs };
  }
}

// ── Store selection ──────────────────────────────────────────────────────────

let cachedStore: RateLimitStore | null = null;
let warnedMissingRedisInProd = false;

function buildStore(): RateLimitStore {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (url && token) {
    return new RedisStore(new Redis({ url, token }));
  }

  // No Redis configured. This is expected (and fine) in local dev/test —
  // NODE_ENV !== 'production' — where a single process is the only
  // "instance" anyway, so an in-memory Map is fully authoritative.
  //
  // In production this in-memory fallback is NOT globally authoritative.
  // Policies that declare `onStoreUnavailable: 'fail-closed'` deny requests
  // with 503, `'degrade'` policies enforce a stricter per-instance cap, and
  // `'fail-open'` policies keep serving. Log once via the structured logger so
  // the misconfiguration is visible immediately without per-request spam.
  if (process.env.NODE_ENV === 'production' && !warnedMissingRedisInProd) {
    warnedMissingRedisInProd = true;
    logStructured(
      'error',
      'rateLimit',
      'UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not set in ' +
        'production. Security-critical routes will fail closed (503) and ' +
        'other routes fall back to an in-memory, per-instance rate limiter ' +
        '(effective limit ~`limit * N` across N warm serverless instances). ' +
        'Configure Upstash Redis (see .env.example) to restore a shared, ' +
        'globally-enforced rate limit.',
    );
  }

  return new InMemoryStore();
}

function getStore(): RateLimitStore {
  if (!cachedStore) {
    cachedStore = buildStore();
  }
  return cachedStore;
}

/**
 * Test-only escape hatch: clears the cached store (and the "already warned"
 * flag) so each test can start from a clean slate and re-evaluate env vars.
 * Not used by application code.
 */
export function _resetRateLimitStoreForTests(): void {
  cachedStore = null;
  warnedMissingRedisInProd = false;
}

/**
 * Test-only: number of keys tracked by the in-memory store, or null when the
 * active store isn't the in-memory one. Not used by application code.
 */
export function _getInMemoryStoreSizeForTests(): number | null {
  return cachedStore instanceof InMemoryStore ? cachedStore.size : null;
}

// ── Store failure handling (issue #1699) ─────────────────────────────────────

/** Consecutive store failures that open the circuit breaker. */
export const BREAKER_FAILURE_THRESHOLD = 3;
/** How long the breaker stays open (store skipped) once tripped. */
export const BREAKER_OPEN_MS = 10_000;
/** Per-request timeout for Redis store operations before failing over. */
export const STORE_TIMEOUT_MS = 2_000;
/** Default divisor applied to `limit` when a policy runs in `'degrade'` mode. */
export const DEGRADED_LIMIT_DIVISOR = 4;
/** Minimum interval between store-failure log lines. */
export const STORE_ERROR_LOG_INTERVAL_MS = 60_000;
/** `retryAfterSec` returned by `fail-closed` / `onStoreError: 'deny'`. */
export const DENY_RETRY_AFTER_SEC = 5;

let consecutiveFailures = 0;
let breakerOpenUntil = 0;
let storeErrorCount = 0;
let lastStoreErrorLogAt = 0;
let localFallbackStore: InMemoryStore | null = null;

function getLocalFallbackStore(): InMemoryStore {
  if (!localFallbackStore) localFallbackStore = new InMemoryStore();
  return localFallbackStore;
}

export function computeDegradedLimit(
  limit: number,
  degradedLimit?: number,
): number {
  if (degradedLimit !== undefined) {
    return Math.max(1, Math.floor(degradedLimit));
  }
  return Math.max(1, Math.floor(limit / DEGRADED_LIMIT_DIVISOR));
}

async function incrementWithTimeout(
  store: RateLimitStore,
  key: string,
  windowMs: number,
  timeoutMs: number,
): Promise<{ count: number; ttlMs: number }> {
  if (!(store instanceof RedisStore) || timeoutMs <= 0) {
    return store.increment(key, windowMs);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      store.increment(key, windowMs),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('rate-limit store timed out')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function recordStoreError(err: unknown) {
  storeErrorCount += 1;
  consecutiveFailures += 1;
  if (consecutiveFailures >= BREAKER_FAILURE_THRESHOLD) {
    breakerOpenUntil = Date.now() + BREAKER_OPEN_MS;
  }
  const now = Date.now();
  if (now - lastStoreErrorLogAt >= STORE_ERROR_LOG_INTERVAL_MS) {
    lastStoreErrorLogAt = now;
    logStructured('error', 'rateLimit', 'store.increment failed', {
      rateLimitStoreErrorsTotal: storeErrorCount,
      circuitBreakerOpen: now < breakerOpenUntil,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Snapshot of the rate limiter's runtime health for `/api/admin/health`
 * (issue #1831). Reports `'degraded'` when production runs without Redis or
 * when the runtime Redis circuit breaker is currently open.
 */
export function getRateLimiterHealth(): RateLimiterHealth {
  const redisConfigured = Boolean(
    process.env.UPSTASH_REDIS_REST_URL?.trim() &&
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim(),
  );
  const circuitBreakerOpen = Date.now() < breakerOpenUntil;
  const isProd = process.env.NODE_ENV === 'production';

  if (circuitBreakerOpen) {
    return {
      status: 'degraded',
      mode: redisConfigured ? 'redis' : 'memory',
      redisConfigured,
      circuitBreakerOpen: true,
      consecutiveFailures,
      storeErrorCount,
      reason:
        'Redis rate-limit store circuit breaker is open after repeated failures',
    };
  }

  if (isProd && !redisConfigured) {
    return {
      status: 'degraded',
      mode: 'memory',
      redisConfigured: false,
      circuitBreakerOpen: false,
      consecutiveFailures,
      storeErrorCount,
      reason:
        'Upstash Redis is not configured in production; fail-closed routes return 503 and other routes use per-instance memory',
    };
  }

  return {
    status: 'ok',
    mode: redisConfigured ? 'redis' : 'memory',
    redisConfigured,
    circuitBreakerOpen: false,
    consecutiveFailures,
    storeErrorCount,
  };
}

/** Compact limiter summary returned by the admin health API. */
export function getRateLimitHealthSnapshot() {
  const health = getRateLimiterHealth();
  return {
    status: !health.redisConfigured
      ? process.env.NODE_ENV === 'production'
        ? 'unavailable'
        : 'not_configured'
      : health.circuitBreakerOpen
        ? 'degraded'
        : 'configured',
    configured: health.redisConfigured,
    circuitOpen: health.circuitBreakerOpen,
    consecutiveFailures: health.consecutiveFailures,
  } as const;
}

/** Test-only: resets breaker, failure counters and the local fallback store. */
export function _resetRateLimitBreakerForTests(): void {
  consecutiveFailures = 0;
  breakerOpenUntil = 0;
  storeErrorCount = 0;
  lastStoreErrorLogAt = 0;
  localFallbackStore = null;
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Check (and consume) one unit of rate-limit budget for `key`.
 *
 * `key` should namespace by both the caller (e.g. route name) and the
 * client identity (e.g. IP) — callers here use keys like
 * `players-search:<ip>` and `ipfs-upload:<ip>` so the two routes' limits
 * never collide with each other in a shared store.
 *
 * Store unavailability (either Redis unconfigured in production or Redis
 * erroring/timing out at runtime) is handled per `opts.onStoreUnavailable`
 * (issue #1831) or legacy `opts.onStoreError` (issue #1699). Failures are
 * logged at a bounded rate via the structured logger, and after repeated
 * failures a circuit breaker skips Redis for `BREAKER_OPEN_MS` so requests do
 * not wait on per-request timeouts.
 */
export async function checkRateLimit(
  key: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  const store = getStore();
  let effectiveLimit = opts.limit;

  // Case 1: Redis is not configured in production (in-memory fallback).
  if (process.env.NODE_ENV === 'production' && store instanceof InMemoryStore) {
    if (opts.onStoreUnavailable === 'fail-closed') {
      return {
        limited: true,
        unavailable: true,
        retryAfterSec: DENY_RETRY_AFTER_SEC,
      };
    }
    if (opts.onStoreUnavailable === 'degrade') {
      effectiveLimit = computeDegradedLimit(opts.limit, opts.degradedLimit);
    }
  }

  let count: number;
  let ttlMs: number;
  try {
    if (store instanceof RedisStore && Date.now() < breakerOpenUntil) {
      throw new Error('rate-limit store circuit breaker open');
    }
    ({ count, ttlMs } = await incrementWithTimeout(
      store,
      key,
      opts.windowMs,
      opts.storeTimeoutMs ?? STORE_TIMEOUT_MS,
    ));
    if (store instanceof RedisStore) {
      consecutiveFailures = 0;
    }
  } catch (err) {
    if (Date.now() >= breakerOpenUntil) recordStoreError(err);

    if (opts.onStoreUnavailable !== undefined) {
      if (opts.onStoreUnavailable === 'fail-closed') {
        return {
          limited: true,
          unavailable: true,
          retryAfterSec: DENY_RETRY_AFTER_SEC,
        };
      }
      if (opts.onStoreUnavailable === 'fail-open') {
        return { limited: false };
      }
      // 'degrade': stricter per-instance in-memory cap.
      effectiveLimit = computeDegradedLimit(opts.limit, opts.degradedLimit);
      ({ count, ttlMs } = await getLocalFallbackStore().increment(
        key,
        opts.windowMs,
      ));
    } else {
      const mode = opts.onStoreError ?? 'allow';
      if (mode === 'deny') {
        return { limited: true, retryAfterSec: DENY_RETRY_AFTER_SEC };
      }
      if (mode === 'allow' || store instanceof InMemoryStore) {
        return { limited: false };
      }
      ({ count, ttlMs } = await getLocalFallbackStore().increment(
        key,
        opts.windowMs,
      ));
    }
  }

  if (count > effectiveLimit) {
    // Never log the raw key: it embeds the client IP or wallet address.
    logStructured('warn', 'rateLimit', 'Rate limit exceeded', {
      subject: hashIdentifier(key),
      limit: effectiveLimit,
      windowMs: opts.windowMs,
    });
    return { limited: true, retryAfterSec: Math.ceil(ttlMs / 1000) };
  }

  return { limited: false };
}

export { getClientIp } from './clientIp';
