/**
 * Typed Soroban transaction lifecycle module (#1476).
 *
 * Problem: Every contract-writing hook and form re-implements the
 * sign → submit → extract hash → map error flow and reaches into untyped
 * results:
 *   hooks/useTrialOffer.ts:67        (result as any)?.hash
 *   hooks/useValidator.ts:112        (result as any)?.hash
 *   components/validator/RevokeForm.tsx:106,113,350,372,379
 *   components/academy/BulkPlayerImport.tsx:365
 *   hooks/usePayToContact.ts
 *
 * Each copy handles pending, timeout and failure states slightly differently,
 * making the codebase fragile and hard to audit.
 *
 * Solution: A single typed module that:
 *   1. Defines `SorobanTxResult` — the canonical success shape every hook
 *      should use instead of `any`.
 *   2. Exports `extractTxHash(result)` — converts either a bare string hash
 *      (from WalletContext.signAndSubmit) or a full SorobanRpc response
 *      (from lib/stellar.ts signAndSubmitTx) into a plain `string | null`.
 *      Eliminates every `(result as any)?.hash` occurrence.
 *   3. Exports `runSorobanTx<T>()` — wraps the sign → submit → extract hash
 *      → map error flow in a single, well-typed helper that hooks can call
 *      instead of duplicating try/catch boilerplate.
 *   4. Re-exports `TransactionFailedError` and `TransactionTimeoutError` so
 *      call-sites that import from here don't need a separate import from
 *      lib/stellar.
 *   5. Exports shared stuck-transaction detection (`isStuckSubmission`,
 *      `detectStuckTransaction`) and fee-bump helpers
 *      (`buildFeeBumpTransaction`, `computeFeeBumpInclusionFee`) so a
 *      transaction stuck under surge pricing can be re-submitted as a
 *      fee-bump without risking double application (#1820).
 *
 * Usage (replacing the scattered pattern in hooks/useTrialOffer.ts etc.):
 *
 *   import { runSorobanTx } from '@/lib/sorobanTx';
 *
 *   const { hash, error } = await runSorobanTx(() => signAndSubmit(xdr));
 *   if (error) { ... }
 *   setTxHash(hash);
 */

import {
  FeeBumpTransaction,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { TransactionFailedError, TransactionTimeoutError } from '@/lib/stellar';
import { extractContractErrorKey } from '@/lib/contractErrorMessage';

export { TransactionFailedError, TransactionTimeoutError };

// ── Canonical result type ─────────────────────────────────────────────────────

/**
 * The normalised outcome of a Soroban contract write operation.
 *
 * - `success: true`  → `hash` is the confirmed transaction hash; `error` is null.
 * - `success: false` → `error` is a user-facing message; `hash` may still be
 *   set when the chain confirmed the tx but it landed as FAILED, or when a
 *   timeout occurred (hash is known but confirmation is uncertain).
 */
export type SorobanTxResult =
  | { success: true; hash: string; error: null }
  | { success: false; hash: string | null; error: string };

// ── SorobanRpc response duck-type ─────────────────────────────────────────────

/**
 * Minimal interface that covers both:
 *   - The full `SorobanRpc.Api.GetSuccessfulTransactionResponse` returned by
 *     `lib/stellar.ts#signAndSubmitTx` (has a `.hash` field set by the
 *     `pollTransaction` path through `rpc.sendTransaction.hash`).
 *   - Any future response shape that carries a `hash` string property.
 *
 * By duck-typing rather than importing `SorobanRpc` we avoid a hard coupling
 * to `@stellar/stellar-sdk`'s internal API surface in this utility module.
 */
interface HasHash {
  hash: string;
}

function hasHashProp(v: unknown): v is HasHash {
  return (
    typeof v === 'object' &&
    v !== null &&
    'hash' in v &&
    typeof (v as Record<string, unknown>).hash === 'string'
  );
}

// ── extractTxHash ─────────────────────────────────────────────────────────────

/**
 * Extracts a transaction hash from whatever `signAndSubmit`/`signAndSubmitTx`
 * returned.
 *
 * Call-sites that used `(result as any)?.hash ?? null` or
 * `typeof result === 'string' ? result : (result as any)?.hash ?? null`
 * should be replaced with `extractTxHash(result)`.
 *
 * @param result  The value returned by `signAndSubmit` (a bare hash string),
 *                `signAndSubmitTx` (a SorobanRpc response object with a `.hash`
 *                property), or any unknown/untyped intermediate.
 * @returns The hash string, or `null` if it cannot be extracted.
 */
export function extractTxHash(result: unknown): string | null {
  if (typeof result === 'string' && result.length > 0) return result;
  if (hasHashProp(result)) return result.hash;
  return null;
}

// ── Stuck-transaction detection (shared with onboarding background sync) ─────

/**
 * Default number of ledgers a submission may stay pending before it is
 * considered "stuck" (queued under surge pricing) rather than merely slow.
 * Stellar closes a ledger roughly every 5 seconds, so 10 ledgers ≈ 50s.
 */
export const DEFAULT_STUCK_LEDGER_THRESHOLD = 10;

/**
 * The `TRY_AGAIN_LATER` submission status returned by Soroban RPC when the
 * network queue is saturated (typically surge pricing).
 */
export const TRY_AGAIN_LATER_STATUS = 'TRY_AGAIN_LATER';

/**
 * Minimal shape of a Soroban RPC `sendTransaction` response, duck-typed so
 * this module does not depend on the SDK's RPC namespace.
 */
interface SubmissionStatusLike {
  status?: unknown;
  errorResultXdr?: unknown;
}

function getSubmissionStatus(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'status' in value) {
    const status = (value as SubmissionStatusLike).status;
    if (typeof status === 'string') return status;
  }
  return null;
}

/**
 * Returns `true` when a submission response (or raw status string) indicates
 * the transaction was accepted into the queue but not yet included —
 * i.e. `TRY_AGAIN_LATER`.
 *
 * Shared by the Soroban tx flow and the onboarding background sync (#1770) so
 * both classify queued submissions identically.
 */
export function isTryAgainLater(response: unknown): boolean {
  return getSubmissionStatus(response) === TRY_AGAIN_LATER_STATUS;
}

export interface StuckDetectionInput {
  /** Raw submission response (or status string) from `sendTransaction`. */
  submission?: unknown;
  /**
   * Number of ledgers elapsed since submission without a result. When this
   * reaches `ledgerThreshold` the transaction is considered stuck.
   */
  ledgersElapsed?: number;
  /** Ledger threshold; defaults to `DEFAULT_STUCK_LEDGER_THRESHOLD`. */
  ledgerThreshold?: number;
  /** Optional error thrown while polling — inspected for TRY_AGAIN_LATER. */
  error?: unknown;
}

/**
 * Shared stuck-transaction detector (#1820 / #1770).
 *
 * A transaction is "stuck" when either:
 *   1. Submission returned `TRY_AGAIN_LATER` (queued under surge pricing), or
 *   2. Polling exceeded `ledgerThreshold` ledgers without a result.
 *
 * Returns `true` for stuck, `false` otherwise. Never throws.
 */
export function isStuckSubmission(input: StuckDetectionInput): boolean {
  if (isTryAgainLater(input.submission)) return true;

  if (input.error !== undefined) {
    const message =
      input.error instanceof Error
        ? input.error.message
        : String(input.error ?? '');
    if (message.includes(TRY_AGAIN_LATER_STATUS)) return true;
  }

  const threshold = input.ledgerThreshold ?? DEFAULT_STUCK_LEDGER_THRESHOLD;
  if (
    typeof input.ledgersElapsed === 'number' &&
    Number.isFinite(input.ledgersElapsed) &&
    input.ledgersElapsed >= threshold
  ) {
    return true;
  }

  return false;
}

/**
 * Convenience wrapper returning a discriminated result describing *why* a
 * submission is stuck, or `null` when it is not stuck.
 */
export type StuckReason = 'try_again_later' | 'ledger_timeout';

export function detectStuckTransaction(
  input: StuckDetectionInput,
): { stuck: true; reason: StuckReason } | { stuck: false; reason: null } {
  if (isTryAgainLater(input.submission)) {
    return { stuck: true, reason: 'try_again_later' };
  }

  if (input.error !== undefined) {
    const message =
      input.error instanceof Error
        ? input.error.message
        : String(input.error ?? '');
    if (message.includes(TRY_AGAIN_LATER_STATUS)) {
      return { stuck: true, reason: 'try_again_later' };
    }
  }

  const threshold = input.ledgerThreshold ?? DEFAULT_STUCK_LEDGER_THRESHOLD;
  if (
    typeof input.ledgersElapsed === 'number' &&
    Number.isFinite(input.ledgersElapsed) &&
    input.ledgersElapsed >= threshold
  ) {
    return { stuck: true, reason: 'ledger_timeout' };
  }

  return { stuck: false, reason: null };
}

// ── Error classification ──────────────────────────────────────────────────────

/**
 * Extracts a stable, user-facing error message from a Soroban transaction
 * error, keeping the per-caller variation in error messages out of hooks.
 *
 * The `i18nKey` field is populated when the error maps to a known contract
 * error code (see lib/contractErrorMessage.ts). Callers that use `next-intl`
 * can pass it directly to `t(key)`.
 */
export interface SorobanTxError {
  message: string;
  /** Populated when the error maps to a known contract-error i18n key. */
  i18nKey: string | null;
  /** Whether the chain confirmed the tx as FAILED (vs a pre-submission error). */
  onChainFailure: boolean;
  /** Whether the error is a polling timeout (tx may still confirm later). */
  timeout: boolean;
  /**
   * Whether the transaction is stuck in the queue (TRY_AGAIN_LATER or no
   * inclusion within the ledger threshold) and can be sped up with a
   * fee-bump (#1820).
   */
  stuck: boolean;
  /**
   * The signed inner transaction XDR, retained when `stuck` is true so the
   * caller can wrap it in a `FeeBumpTransaction` without re-signing the inner
   * transaction.
   */
  innerXdr: string | null;
  /**
   * The transaction hash, present when the tx reached the chain but failed or
   * timed out — useful for linking to a block explorer.
   */
  hash: string | null;
}

/**
 * Classifies a caught error into a structured `SorobanTxError`.
 *
 * Handles:
 *   - `TransactionFailedError` (on-chain FAILED status)
 *   - `TransactionTimeoutError` (polling timed out)
 *   - Stuck submissions (TRY_AGAIN_LATER / ledger threshold exceeded)
 *   - Contract error strings (extractContractErrorKey)
 *   - Generic Error / unknown values
 */
export function classifySorobanError(err: unknown): SorobanTxError {
  if (err instanceof TransactionFailedError) {
    const hash = extractTxHash(err) ?? null;
    return {
      message: err.message,
      i18nKey: null,
      onChainFailure: true,
      timeout: false,
      stuck: false,
      innerXdr: null,
      hash,
    };
  }

  if (err instanceof TransactionTimeoutError) {
    const hash = extractTxHash(err) ?? null;
    const stuck = isStuckSubmission({ error: err });
    return {
      message: err.message,
      i18nKey: null,
      onChainFailure: false,
      timeout: true,
      stuck,
      innerXdr: null,
      hash,
    };
  }

  const rawMessage =
    err instanceof Error ? err.message : String(err ?? 'Transaction failed');
  const i18nKey = extractContractErrorKey(rawMessage);
  const stuck = isStuckSubmission({ error: err });

  return {
    message: rawMessage,
    i18nKey,
    onChainFailure: false,
    timeout: false,
    stuck,
    innerXdr: null,
    hash: null,
  };
}

// ── Fee-bump helpers (#1820) ──────────────────────────────────────────────────

/**
 * Computes the inclusion fee (in stroops) to use for a fee-bump transaction.
 *
 * Only the *inclusion* fee is bumped — Soroban resource fees are part of the
 * inner transaction's footprint and are not affected by the fee-bump's outer
 * fee. The returned value is the total outer fee (inner inclusion fee +
 * bump), capped by `maxFeeStroops` when provided.
 *
 * @param innerInclusionFeeStroops  The inner transaction's inclusion fee.
 * @param targetInclusionFeeStroops The desired inclusion fee (e.g. p90 estimate).
 * @param maxFeeStroops             Optional cap (e.g. MAX_INCLUSION_FEE_STROOPS).
 */
export function computeFeeBumpInclusionFee(
  innerInclusionFeeStroops: number,
  targetInclusionFeeStroops: number,
  maxFeeStroops?: number,
): number {
  const inner = Math.max(0, Math.floor(innerInclusionFeeStroops));
  const target = Math.max(inner, Math.floor(targetInclusionFeeStroops));
  const capped =
    typeof maxFeeStroops === 'number' && Number.isFinite(maxFeeStroops)
      ? Math.min(target, Math.max(inner, Math.floor(maxFeeStroops)))
      : target;
  return capped;
}

/**
 * Wraps a signed inner transaction XDR in a `FeeBumpTransaction` whose fee
 * source is `feeSource` and whose outer fee is `inclusionFee` stroops.
 *
 * The inner transaction (and therefore its hash) is unchanged, so the
 * original transaction can never be applied twice: the network will only
 * include one of the two envelopes, and both refer to the same inner hash.
 *
 * Only the inclusion fee is bumped — Soroban resource fees live inside the
 * inner transaction and are untouched.
 *
 * @param innerXdr     Base64 XDR of the signed inner transaction.
 * @param feeSource    Account ID that pays the bumped fee (the user's account).
 * @param inclusionFee Total outer fee in stroops (must be >= inner fee).
 * @returns The unsigned `FeeBumpTransaction`, ready to be signed by the wallet.
 */
export function buildFeeBumpTransaction(
  innerXdr: string,
  feeSource: string,
  inclusionFee: number,
): FeeBumpTransaction {
  if (!innerXdr || typeof innerXdr !== 'string') {
    throw new Error('buildFeeBumpTransaction: innerXdr is required');
  }
  if (!feeSource || typeof feeSource !== 'string') {
    throw new Error('buildFeeBumpTransaction: feeSource is required');
  }
  if (!Number.isFinite(inclusionFee) || inclusionFee <= 0) {
    throw new Error('buildFeeBumpTransaction: inclusionFee must be positive');
  }

  const inner = TransactionBuilder.fromXDR(innerXdr, '') as
    | Transaction
    | FeeBumpTransaction;

  if (inner instanceof FeeBumpTransaction) {
    throw new Error(
      'buildFeeBumpTransaction: inner transaction is already a fee-bump',
    );
  }

  const innerFee = Number(inner.fee);
  if (inclusionFee < innerFee) {
    throw new Error(
      `buildFeeBumpTransaction: inclusionFee (${inclusionFee}) must be >= inner fee (${innerFee})`,
    );
  }

  return TransactionBuilder.buildFeeBumpTransaction(
    feeSource,
    String(inclusionFee),
    inner,
    inner.networkPassphrase ?? '',
  );
}

/**
 * Returns the inner transaction hash for a fee-bump envelope. Because the
 * fee-bump wraps the original inner transaction, the inner hash is identical
 * to the original submission's hash — this is the guarantee that prevents
 * double application.
 */
export function getInnerTxHash(feeBump: FeeBumpTransaction): string {
  return feeBump.innerTransaction.hash().toString('hex');
}

// ── runSorobanTx ──────────────────────────────────────────────────────────────

/**
 * Options for `runSorobanTx`.
 */
export interface RunSorobanTxOptions {
  /**
   * Called with the error immediately after it is classified, before the
   * function returns.  Use this for side-effects (e.g. showing a toast,
   * logging to Sentry) without duplicating the catch block.
   */
  onError?: (err: SorobanTxError) => void;
  /**
   * The signed inner transaction XDR. When the submission is detected as
   * stuck, this is retained on the classified error (`innerXdr`) so the
   * caller can offer a fee-bump resubmission (#1820).
   */
  innerXdr?: string;
  /**
   * Number of ledgers elapsed since submission without a result. Used by the
   * shared stuck detector.
   */
  ledgersElapsed?: number;
  /** Ledger threshold for stuck detection; defaults to 10. */
  ledgerThreshold?: number;
}

/**
 * Runs a Soroban contract write operation end-to-end and returns a typed
 * `SorobanTxResult`.
 *
 * This is the primary replacement for the scattered sign → submit → extract
 * hash → map error pattern.  Pass a thunk that calls `signAndSubmit(xdr)` (or
 * any async operation that resolves to a tx hash / SorobanRpc response):
 *
 * ```ts
 * // Before (useTrialOffer.ts):
 * const result = await signAndSubmit(xdr);
 * setTxHash((result as any)?.hash ?? null);
 *
 * // After:
 * const txResult = await runSorobanTx(() => signAndSubmit(xdr));
 * if (txResult.success) setTxHash(txResult.hash);
 * else setError(txResult.error);
 * ```
 *
 * The function never throws — all errors are captured into the returned
 * `SorobanTxResult`.  If you need the raw error (e.g. to re-throw for an
 * outer guard), use `classifySorobanError` directly.
 *
 * @param fn   Async factory that performs the sign+submit work and resolves
 *             with a raw result (string hash or SorobanRpc response object).
 * @param opts Optional callbacks.
 * @returns    A `SorobanTxResult` — never rejects.
 */
export async function runSorobanTx(
  fn: () => Promise<unknown>,
  opts: RunSorobanTxOptions = {},
): Promise<SorobanTxResult> {
  try {
    const raw = await fn();

    // A submission response of TRY_AGAIN_LATER means the tx is queued, not
    // failed — surface it as a stuck error so the caller can offer a fee-bump.
    if (isTryAgainLater(raw)) {
      const err: SorobanTxError = {
        message: 'Transaction is queued (TRY_AGAIN_LATER)',
        i18nKey: null,
        onChainFailure: false,
        timeout: false,
        stuck: true,
        innerXdr: opts.innerXdr ?? null,
        hash: extractTxHash(raw),
      };
      opts.onError?.(err);
      return { success: false, hash: err.hash, error: err.message };
    }

    const hash = extractTxHash(raw);
    if (!hash) {
      // fn resolved but no hash could be extracted — treat as a failure so
      // callers never receive `{ success: true, hash: '' }`.
      const err: SorobanTxError = {
        message: 'Transaction submitted but no transaction hash was returned',
        i18nKey: null,
        onChainFailure: false,
        timeout: false,
        stuck: false,
        innerXdr: null,
        hash: null,
      };
      opts.onError?.(err);
      return { success: false, hash: null, error: err.message };
    }
    return { success: true, hash, error: null };
  } catch (err) {
    const classified = classifySorobanError(err);
    const stuck =
      classified.stuck ||
      isStuckSubmission({
        error: err,
        ledgersElapsed: opts.ledgersElapsed,
        ledgerThreshold: opts.ledgerThreshold,
      });
    const enriched: SorobanTxError = {
      ...classified,
      stuck,
      innerXdr: stuck ? (opts.innerXdr ?? classified.innerXdr) : classified.innerXdr,
    };
    opts.onError?.(enriched);
    return {
      success: false,
      hash: enriched.hash,
      error: enriched.message,
    };
  }
}