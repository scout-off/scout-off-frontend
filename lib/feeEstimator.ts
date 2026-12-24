/**
 * Dynamic inclusion-fee estimation for classic and Soroban transactions.
 *
 * Under network surge pricing the static `BASE_FEE` (100 stroops) is far below
 * the market inclusion fee, so transactions sit in the queue until they expire.
 * This module derives a per-operation inclusion fee from live fee statistics:
 *
 *   - classic transactions: Horizon `/fee_stats`
 *   - Soroban transactions: Soroban RPC `getFeeStats`
 *
 * A percentile (p70 by default, p90 for "fast") is selected and clamped to
 * `MAX_INCLUSION_FEE_STROOPS`. Results are cached for ~10 s with single-flight
 * dedupe so concurrent builders share one network round-trip.
 */
import { Horizon, BASE_FEE as SDK_BASE_FEE } from '@stellar/stellar-sdk';
import { HORIZON_URL, rpc } from './stellar';

/** The SDK exports the minimum fee as a string ("100"). */
const BASE_FEE = Number(SDK_BASE_FEE);

/** Hard ceiling for any inclusion fee we are willing to pay, in stroops. */
export const MAX_INCLUSION_FEE_STROOPS = 10_000;

/** How long a fee estimate is trusted before being re-fetched. */
const FEE_CACHE_TTL_MS = 10_000;

/** Fee percentile to target. `p70` is the default, `p90` is "fast". */
export type FeeSpeed = 'p70' | 'p90';

export interface FeeEstimate {
  /** Inclusion fee per operation, in stroops, clamped to the ceiling. */
  fee: number;
  /** True when the estimate exceeds 10× the base fee (surge conditions). */
  surge: boolean;
}

interface CacheEntry {
  estimate: FeeEstimate;
  fetchedAt: number;
}

type CacheKey = `${'classic' | 'soroban'}:${FeeSpeed}`;

const cache = new Map<CacheKey, CacheEntry>();
const inFlight = new Map<CacheKey, Promise<FeeEstimate>>();

function clampFee(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return BASE_FEE;
  return Math.min(
    Math.max(Math.ceil(raw), BASE_FEE),
    MAX_INCLUSION_FEE_STROOPS,
  );
}

function toEstimate(raw: number): FeeEstimate {
  const fee = clampFee(raw);
  return { fee, surge: fee > BASE_FEE * 10 };
}

function pickPercentile(
  stats: { p70?: string; p90?: string } | undefined,
  speed: FeeSpeed,
): number {
  const value = stats?.[speed];
  const parsed = value ? parseInt(value, 10) : NaN;
  return Number.isFinite(parsed) ? parsed : BASE_FEE;
}

async function fetchClassicFee(speed: FeeSpeed): Promise<FeeEstimate> {
  const server = new Horizon.Server(HORIZON_URL, {
    allowHttp: HORIZON_URL.startsWith('http://'),
  });
  const stats = await server.feeStats();
  return toEstimate(pickPercentile(stats.max_fee, speed));
}

async function fetchSorobanFee(speed: FeeSpeed): Promise<FeeEstimate> {
  const stats = await rpc.getFeeStats();
  return toEstimate(pickPercentile(stats.inclusionFee, speed));
}

/**
 * Returns the inclusion fee (per operation, in stroops) to use for a new
 * transaction, clamped to {@link MAX_INCLUSION_FEE_STROOPS}.
 *
 * @param kind  - `'classic'` (Horizon fee stats) or `'soroban'` (RPC fee stats).
 * @param speed - Percentile to target; defaults to `p70`.
 */
export async function estimateInclusionFee(
  kind: 'classic' | 'soroban',
  speed: FeeSpeed = 'p70',
): Promise<FeeEstimate> {
  const key: CacheKey = `${kind}:${speed}`;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && now - cached.fetchedAt < FEE_CACHE_TTL_MS) {
    return cached.estimate;
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      const estimate =
        kind === 'soroban'
          ? await fetchSorobanFee(speed)
          : await fetchClassicFee(speed);
      cache.set(key, { estimate, fetchedAt: Date.now() });
      return estimate;
    } catch {
      // On failure fall back to the base fee rather than blocking the build.
      return toEstimate(BASE_FEE);
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, request);
  return request;
}

/**
 * Inclusion fee for a classic (Horizon) transaction, as the string
 * `TransactionBuilder` expects for its `fee` option.
 */
export async function estimateClassicFee(
  speed: FeeSpeed = 'p70',
): Promise<string> {
  const { fee } = await estimateInclusionFee('classic', speed);
  return String(fee);
}

/** Stroops per XLM (1 XLM = 10^7 stroops). */
const STROOPS_PER_XLM = 10_000_000;

export interface FeeBumpDelta {
  /** Target inclusion fee per operation (p90), clamped to the ceiling. */
  targetFee: number;
  /** Additional inclusion fee per operation over the original, in stroops. */
  deltaStroops: number;
  /** Additional total fee the user would pay, in stroops. */
  totalDeltaStroops: number;
  /** Additional total fee the user would pay, in XLM. */
  deltaXlm: number;
  /** True when the target fee exceeds 10× the base fee (surge conditions). */
  surge: boolean;
}

/**
 * Computes the extra inclusion fee a fee-bump would cost over the original
 * transaction, using the p90 estimate for the given network kind.
 *
 * Only the inclusion fee is bumped: Soroban resource fees are part of the
 * inner transaction and are not affected by the fee-bump wrapper.
 *
 * @param kind         - `'classic'` or `'soroban'`.
 * @param originalFee  - Inclusion fee per operation of the original tx, in stroops.
 * @param operations   - Number of operations in the inner transaction.
 */
export async function estimateFeeBumpDelta(
  kind: 'classic' | 'soroban',
  originalFee: number,
  operations: number,
): Promise<FeeBumpDelta> {
  const { fee: targetFee, surge } = await estimateInclusionFee(kind, 'p90');
  const ops = Number.isFinite(operations) && operations > 0 ? Math.ceil(operations) : 1;
  const original = Number.isFinite(originalFee) && originalFee > 0 ? originalFee : BASE_FEE;
  const deltaStroops = Math.max(0, targetFee - original);
  const totalDeltaStroops = deltaStroops * ops;
  return {
    targetFee,
    deltaStroops,
    totalDeltaStroops,
    deltaXlm: totalDeltaStroops / STROOPS_PER_XLM,
    surge,
  };
}

/** Clears the fee cache. Exposed for tests. */
export function clearFeeCache(): void {
  cache.clear();
  inFlight.clear();
}
