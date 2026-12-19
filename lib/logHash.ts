import { createHmac } from 'crypto';

/**
 * Stable, non-reversible identifier hashing for log lines (issue #1850).
 *
 * Rate-limit and security warnings must never contain a raw Stellar address
 * or client IP. Instead they log `hashIdentifier(subject)` — an HMAC-SHA256
 * keyed by a deployment-scoped secret, so the same subject always maps to the
 * same short digest within a deployment (repeated offenders stay correlatable)
 * while the raw identifier is not recoverable from the logs.
 *
 * The key comes from `LOG_HASH_SECRET` when set; otherwise it is derived from
 * other server-only secrets so a deployment still has a stable key without
 * extra configuration. In dev/test a fixed fallback keeps hashes deterministic.
 */

const HASH_PREFIX = 'h_';
const HASH_HEX_LENGTH = 16;

function resolveHashKey(): string {
  return (
    process.env.LOG_HASH_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.CRON_SECRET ||
    'scout-off-dev-log-hash-key'
  );
}

/**
 * Returns a stable, opaque digest for `subject` (an IP, wallet address, or
 * rate-limit key). Empty/unknown subjects collapse to a single constant so
 * they never leak or fragment correlation.
 */
export function hashIdentifier(subject: string | null | undefined): string {
  const normalized = (subject ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'unknown') return `${HASH_PREFIX}unknown`;
  const digest = createHmac('sha256', resolveHashKey())
    .update(normalized)
    .digest('hex')
    .slice(0, HASH_HEX_LENGTH);
  return `${HASH_PREFIX}${digest}`;
}
