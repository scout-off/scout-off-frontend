/**
 * Rate-limit policy table (#1474), kept free of server-only imports so the
 * Edge middleware can read the admin policies without pulling in the
 * session store (which uses Node's fs). Routes should keep importing from
 * `@/lib/rateLimitPolicies`, which re-exports everything here alongside
 * `applyRateLimit`.
 *
 * Every policy MUST declare `onStoreUnavailable` (issue #1831) so that when
 * Upstash Redis is unconfigured in production or unreachable at runtime, each
 * route has an explicit, reviewed security posture:
 * - `'fail-closed'`: return 503 (`RATE_LIMIT_UNAVAILABLE`) for security-critical
 *   routes (auth, contact vault, admin APIs, moderation, GDPR export/deletion)
 *   where per-instance fallback would multiply the effective limit by N warm
 *   instances.
 * - `'degrade'`: fall back to a stricter per-instance in-memory cap
 *   (`degradedLimit ?? max(1, floor(limit / 4))`) for user write/upload flows
 *   that should remain bounded without hard-failing during a brief Redis blip.
 * - `'fail-open'`: allow non-sensitive reads and telemetry to keep serving.
 */
import type { OnStoreUnavailable, RateLimitOptions } from './rateLimit';

// ── Policy definition ─────────────────────────────────────────────────────────

/**
 * Which dimension(s) a policy is keyed on. Authenticated routes should use
 * `'wallet'` or `'ip+wallet'` so a single wallet cannot rotate IPs to evade
 * limits, and NAT-ed users (common on mobile carriers) do not share a single
 * IP bucket.
 */
export type RateLimitIdentity = 'ip' | 'wallet' | 'ip+wallet';

export interface RateLimitPolicy extends RateLimitOptions {
  /** Used as the first segment of the Redis/in-memory key: `<slug>:<ip>`. */
  slug: string;
  /**
   * Human-readable message returned in the 429 body. Should describe what
   * the caller was trying to do, not the technical limit.
   */
  message: string;
  /**
   * Required behaviour when the shared Redis store is unavailable in
   * production (unconfigured or erroring/timing out at runtime).
   */
  onStoreUnavailable: OnStoreUnavailable;
  /**
   * Keying dimension. Defaults to `'ip'` when omitted. Authenticated routes
   * should set `'wallet'` or `'ip+wallet'`.
   */
  identity?: RateLimitIdentity;
}

// ── Registry ──────────────────────────────────────────────────────────────────

/**
 * Every API route that needs per-IP rate limiting must have an entry here.
 * Limits are intentionally conservative defaults — tune via env overrides or
 * follow-up PRs once real traffic data is available.
 */
export const POLICIES = {
  // ── Auth ────────────────────────────────────────────────────────────────────

  /** SEP-10 challenge + verify are the login critical path — brute-force /
   *  wallet enumeration must not scale with warm instance count, so fail closed
   *  when shared state is unavailable in production. */
  authSep10: {
    slug: 'auth-sep10',
    onStoreUnavailable: 'fail-closed',
    onStoreError: 'local',
    limit: 20,
    windowMs: 60_000,
    message: 'Too many authentication requests. Please try again shortly.',
  },

  /** Token refresh rotates credentials — fail closed when Redis is unavailable
   *  so credential-rotation abuse cannot bypass limits across instances. */
  authRefresh: {
    slug: 'auth-refresh',
    onStoreUnavailable: 'fail-closed',
    onStoreError: 'local',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many session refresh requests.',
    identity: 'ip+wallet',
  },

  /** Logout-all terminates every active session — security-critical mutation,
   *  fail closed when shared limiting is unavailable. */
  authLogoutAll: {
    slug: 'auth-logout-all',
    onStoreUnavailable: 'fail-closed',
    onStoreError: 'local',
    limit: 5,
    windowMs: 60_000,
    message: 'Too many logout requests. Please wait before trying again.',
    identity: 'ip+wallet',
  },

  /** Session listing / revocation — degrade to a stricter per-instance limit
   *  so legitimate users can still inspect/revoke their own sessions. */
  authSessions: {
    slug: 'auth-sessions',
    onStoreUnavailable: 'degrade',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many session requests. Please slow down.',
    identity: 'ip+wallet',
  },

  // ── Players / Search ────────────────────────────────────────────────────────

  /** Typeahead search is a public read endpoint — fail open so discovery stays
   *  available during a Redis outage. */
  playersSearch: {
    slug: 'players-search',
    onStoreUnavailable: 'fail-open',
    limit: 20,
    windowMs: 10_000,
    message: 'Too many search requests. Please slow down.',
  },

  // ── CV ──────────────────────────────────────────────────────────────────────

  /** CV signing performs multiple Soroban reads per call — degrade to a
   *  stricter per-instance limit to cap RPC amplification without blocking all exports. */
  cvSign: {
    slug: 'cv-sign',
    onStoreUnavailable: 'degrade',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many CV export requests. Please try again shortly.',
  },

  /** Verifiable-credential export signs on-chain milestones. */
  cvVc: {
    slug: 'cv-vc',
    onStoreUnavailable: 'fail-closed',
    limit: 5,
    windowMs: 60_000,
    message: 'Too many credential export requests. Please try again shortly.',
    identity: 'ip+wallet',
  },

  cvVcVerify: {
    slug: 'cv-vc-verify',
    onStoreUnavailable: 'fail-closed',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many credential verification requests. Please slow down.',
  },

  cvVcStatus: {
    slug: 'cv-vc-status',
    onStoreUnavailable: 'fail-closed',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many credential status requests. Please slow down.',
  },

  // ── IPFS uploads ────────────────────────────────────────────────────────────

  /** Upload initiation allocates storage/pinning quota — degrade to a strict
   *  per-instance cap so storage abuse stays bounded when Redis is unavailable. */
  ipfsUploadInit: {
    slug: 'ipfs-upload-init',
    onStoreUnavailable: 'degrade',
    limit: 20,
    windowMs: 60_000,
    message: 'Too many upload requests. Please try again shortly.',
  },

  /** Chunk upload — degrade to a tighter per-instance cap so in-flight uploads
   *  stay bounded against storage/bandwidth abuse. */
  ipfsUploadChunk: {
    slug: 'ipfs-upload-chunk',
    onStoreUnavailable: 'degrade',
    limit: 200,
    windowMs: 60_000,
    message: 'Upload rate limit exceeded. Please slow down.',
  },

  /** Legacy single-request upload endpoint — degrade to a strict per-instance
   *  cap to bound pinning abuse. */
  ipfsUpload: {
    slug: 'ipfs-upload',
    onStoreUnavailable: 'degrade',
    limit: 20,
    windowMs: 60_000,
    message: 'Too many upload requests. Please try again shortly.',
  },

  /** Superseded-IPFS listing — non-sensitive read endpoint; fail open. */
  ipfsSuperseded: {
    slug: 'ipfs-superseded',
    onStoreUnavailable: 'fail-open',
    limit: 60,
    windowMs: 60_000,
    message: 'Too many superseded-IPFS requests. Please slow down.',
  },

  // ── Media ───────────────────────────────────────────────────────────────────

  /** Media abuse reports — degrade to a strict per-instance limit to prevent
   *  report spam while still allowing safety reports through. */
  mediaReport: {
    slug: 'media-report',
    onStoreUnavailable: 'degrade',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many media reports. Please wait before reporting again.',
  },

  /** Media denylist mutations — privileged moderation action; fail closed when
   *  shared rate limiting is unavailable. */
  mediaDenylist: {
    slug: 'media-denylist',
    onStoreUnavailable: 'fail-closed',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many denylist requests. Please slow down.',
    identity: 'ip+wallet',
  },

  // ── CSP reports ─────────────────────────────────────────────────────────────

  /** CSP violation reports are best-effort browser telemetry — fail open. */
  cspReport: {
    slug: 'csp-report',
    onStoreUnavailable: 'fail-open',
    limit: 30,
    windowMs: 60_000,
    message: 'CSP report rate limit exceeded.',
  },

  // ── Contact vault ────────────────────────────────────────────────────────────

  /** Contact details release discloses private PII after on-chain verification —
   *  fail closed when shared rate limiting is unavailable in production. */
  contactRelease: {
    slug: 'contact-release',
    onStoreUnavailable: 'fail-closed',
    onStoreError: 'local',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many contact requests. Please try again shortly.',
    identity: 'ip+wallet',
  },

  /** Player-facing log of scouts who unlocked their contact details. */
  contactAccessLog: {
    slug: 'contact-access-log',
    onStoreUnavailable: 'fail-closed',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many contact history requests. Please slow down.',
    identity: 'ip+wallet',
  },

  /** Contact vault upload writes encrypted PII — fail closed when shared rate
   *  limiting is unavailable in production. */
  contactVaultUpload: {
    slug: 'contact-vault',
    onStoreUnavailable: 'fail-closed',
    onStoreError: 'local',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many vault upload requests. Please try again shortly.',
    identity: 'ip+wallet',
  },

  // ── Disputes ─────────────────────────────────────────────────────────────────

  /** Creating a dispute touches the DB and notifications — degrade to a strict
   *  per-instance cap. */
  disputeCreate: {
    slug: 'dispute-create',
    onStoreUnavailable: 'degrade',
    limit: 5,
    windowMs: 60_000,
    message:
      'Too many dispute submissions. Please wait before submitting again.',
    identity: 'ip+wallet',
  },

  /** Adding evidence to an existing dispute — degrade to a strict per-instance cap. */
  disputeEvidence: {
    slug: 'dispute-evidence',
    onStoreUnavailable: 'degrade',
    limit: 20,
    windowMs: 60_000,
    message: 'Too many evidence uploads. Please slow down.',
    identity: 'ip+wallet',
  },

  /** Deciding a dispute is a privileged admin action — fail closed. */
  disputeDecide: {
    slug: 'dispute-decide',
    onStoreUnavailable: 'fail-closed',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many dispute decisions. Please slow down.',
    identity: 'ip+wallet',
  },

  // ── Notifications ─────────────────────────────────────────────────────────

  /** Preference updates are low-frequency user writes — degrade to a strict
   *  per-instance cap. */
  notificationPreferences: {
    slug: 'notification-prefs',
    onStoreUnavailable: 'degrade',
    limit: 10,
    windowMs: 60_000,
    message: 'Too many preference updates. Please slow down.',
    identity: 'ip+wallet',
  },

  // ── Migration ────────────────────────────────────────────────────────────────

  /** Migration request kicks off an expensive async pipeline — degrade to 1/min
   *  per instance when Redis is unavailable. */
  migrationRequest: {
    slug: 'migration-request',
    onStoreUnavailable: 'degrade',
    degradedLimit: 1,
    limit: 3,
    windowMs: 60_000,
    message: 'Too many migration requests. Please wait before retrying.',
  },

  // ── Data export / deletion ───────────────────────────────────────────────────

  /** Data export generates PII archives — fail closed when shared rate limiting
   *  is unavailable. */
  dataExport: {
    slug: 'data-export',
    onStoreUnavailable: 'fail-closed',
    limit: 3,
    windowMs: 60_000,
    message: 'Too many export requests. Please wait before requesting again.',
    identity: 'ip+wallet',
  },

  /** Data deletion is irreversible — fail closed when shared rate limiting is
   *  unavailable. */
  dataDeletion: {
    slug: 'data-deletion',
    onStoreUnavailable: 'fail-closed',
    limit: 3,
    windowMs: 60_000,
    message: 'Too many deletion requests. Please wait before retrying.',
    identity: 'ip+wallet',
  },

  // ── Watchlist / saved searches / recently viewed ──────────────────────────

  /** Non-sensitive scout UX state — fail open so browsing keeps working. */
  watchlist: {
    slug: 'watchlist',
    onStoreUnavailable: 'fail-open',
    limit: 60,
    windowMs: 60_000,
    message: 'Too many watchlist requests. Please slow down.',
    identity: 'ip+wallet',
  },

  /** Non-sensitive scout saved-search reads/writes — fail open. */
  savedSearches: {
    slug: 'saved-searches',
    onStoreUnavailable: 'fail-open',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many saved-search requests. Please slow down.',
    identity: 'ip+wallet',
  },

  /** Non-sensitive recently-viewed tracking — fail open. */
  recentlyViewed: {
    slug: 'recently-viewed',
    onStoreUnavailable: 'fail-open',
    limit: 60,
    windowMs: 60_000,
    message: 'Too many recently-viewed requests. Please slow down.',
    identity: 'ip+wallet',
  },

  // ── Region waitlist ─────────────────────────────────────────────────────────

  /**
   * "Coming soon" waitlist signup (issue #640). Unauthenticated by design, so
   * it is keyed on IP alone — keep it tight to blunt email-harvesting spam.
   */
  regionWaitlist: {
    slug: 'region-waitlist',
    limit: 5,
    windowMs: 60_000,
    message: 'Too many waitlist signups. Please wait a moment and try again.',
  },

  // ── Milestones ──────────────────────────────────────────────────────────────

  /** Endorsements are signed and persisted — degrade to a stricter per-instance
   *  cap to limit spam. */
  milestoneEndorsement: {
    slug: 'milestone-endorsement',
    onStoreUnavailable: 'degrade',
    limit: 20,
    windowMs: 60_000,
    message: 'Too many endorsement requests. Please slow down.',
    identity: 'ip+wallet',
  },

  // ── Indexer ─────────────────────────────────────────────────────────────────

  /** Indexer stream is a read-only event stream — fail open so live updates
   *  keep working during a Redis outage. */
  indexerStream: {
    slug: 'indexer-stream',
    onStoreUnavailable: 'fail-open',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many indexer stream requests. Please slow down.',
  },

  // ── Upload tracking ──────────────────────────────────────────────────────────

  /** Upload tracking status reads — non-sensitive; fail open. */
  uploadTracking: {
    slug: 'upload-tracking',
    onStoreUnavailable: 'fail-open',
    limit: 60,
    windowMs: 60_000,
    message: 'Too many upload tracking requests. Please slow down.',
  },

  // ── Admin ────────────────────────────────────────────────────────────────────

  /**
   * Admin API default. Moved here from middleware.ts (#1665) so all limits
   * live in one registry. Privileged admin surface — fail closed when shared
   * rate limiting is unavailable in production.
   */
  adminDefault: {
    slug: 'admin-default',
    onStoreUnavailable: 'fail-closed',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many admin requests. Please slow down.',
    identity: 'ip+wallet',
  },

  /** Read-only admin health and config-status diagnostics — degrade to a
   *  stricter per-instance limit instead of failing closed so operators can
   *  still inspect why Redis is unavailable during an outage. */
  adminDiagnostics: {
    slug: 'admin-diagnostics',
    onStoreUnavailable: 'degrade',
    limit: 30,
    windowMs: 60_000,
    message: 'Too many admin diagnostic requests. Please slow down.',
    identity: 'ip+wallet',
  },

  /** Reconcile is privileged and expensive — fail closed when Redis is unavailable. */
  adminReconcile: {
    slug: 'admin-reconcile',
    onStoreUnavailable: 'fail-closed',
    limit: 3,
    windowMs: 60_000,
    message: 'Too many reconcile requests. Please wait before retrying.',
    identity: 'ip+wallet',
  },

  /** Fraud evaluation is privileged and expensive — fail closed when Redis is unavailable. */
  adminFraudEvaluation: {
    slug: 'admin-fraud-evaluation',
    onStoreUnavailable: 'fail-closed',
    limit: 3,
    windowMs: 60_000,
    message: 'Too many fraud-evaluation requests. Please wait before retrying.',
    identity: 'ip+wallet',
  },
} as const satisfies Record<string, RateLimitPolicy>;
