'use client';
import { useCallback, useRef } from 'react';
import { createIdempotencyKey } from '@/lib/idempotency';

/**
 * Idempotency protection for payToContact/subscribe submissions
 * (issue #1177). Wraps a submit action with:
 *
 *  - A synchronous in-flight mutex, checked and set before any `await`, so
 *    a fast double-click — or any re-invocation while a submission is
 *    still pending — returns the SAME in-flight promise instead of
 *    building/signing/submitting a second transaction. This is real
 *    protection: the check happens on the JS call stack before React has
 *    had a chance to re-render the disabled button, so it doesn't depend
 *    on UI state having visually caught up.
 *  - A client-generated idempotency key (crypto.randomUUID()) per NEW
 *    attempt, passed into the action so it's available to include in any
 *    request/log metadata.
 *  - A short-lived cache of the last *successful* result keyed by that
 *    idempotency key, so a caller that retries with the SAME explicit key
 *    (e.g. a future useOfflineQueue/fetchWithRetry integration) gets the
 *    already-completed result instead of resubmitting. A failed attempt is
 *    never cached, so retrying after a failure with the same key still
 *    genuinely retries.
 *
 * What this is NOT: contract-level idempotency (this repo doesn't include
 * the Soroban contract's Rust source, so a contract-level nonce/dedup check
 * can't be added or verified here) or server-side dedup (payToContact and
 * subscribe are direct client-to-RPC calls with no server proxy in this
 * codebase to enforce anything on). See docs/payment-idempotency.md for the
 * full accounting of what layer this protection lives at.
 */
export function useSubmissionGuard<T>() {
  const inFlightRef = useRef<{ key: string; promise: Promise<T> } | null>(null);
  const lastCompletedRef = useRef<{ key: string; result: T } | null>(null);

  // Fee-bump (issue #1820) state. A stuck submission keeps its original inner
  // transaction hash as the idempotency anchor: a fee-bump wraps the same
  // inner tx, so the inner hash never changes and the original can never be
  // applied twice. Only one bump attempt may be in flight at a time, and a
  // bump attempt can be cancelled if the original confirms first.
  const bumpInFlightRef = useRef<{
    innerHash: string;
    promise: Promise<T>;
    cancelled: boolean;
  } | null>(null);
  const bumpCompletedRef = useRef<{ innerHash: string; result: T } | null>(null);

  const submit = useCallback(
    (
      action: (idempotencyKey: string) => Promise<T>,
      explicitKey?: string,
    ): Promise<T> => {
      const key = explicitKey ?? createIdempotencyKey();

      const completed = lastCompletedRef.current;
      if (completed && completed.key === key) {
        return Promise.resolve(completed.result);
      }

      const inFlight = inFlightRef.current;
      if (inFlight) {
        return inFlight.promise;
      }

      const promise = action(key)
        .then((result) => {
          lastCompletedRef.current = { key, result };
          return result;
        })
        .finally(() => {
          inFlightRef.current = null;
        });

      inFlightRef.current = { key, promise };
      return promise;
    },
    [],
  );

  /**
   * Re-submit a stuck transaction as a fee-bump. `innerHash` is the hash of
   * the original inner transaction and acts as the idempotency anchor:
   *
   *  - If a bump for this inner hash already completed, its result is
   *    returned instead of submitting again.
   *  - If a bump for this inner hash is already in flight, the same promise
   *    is returned (no second fee-bump submission).
   *  - If a bump for a *different* inner hash is in flight, the call is
   *    rejected so two bumps can never race.
   *  - If the attempt was cancelled (e.g. the original confirmed first), the
   *    action is not invoked and the returned promise rejects.
   */
  const submitFeeBump = useCallback(
    (
      innerHash: string,
      action: (idempotencyKey: string) => Promise<T>,
    ): Promise<T> => {
      const completed = bumpCompletedRef.current;
      if (completed && completed.innerHash === innerHash) {
        return Promise.resolve(completed.result);
      }

      const inFlight = bumpInFlightRef.current;
      if (inFlight) {
        if (inFlight.innerHash === innerHash) {
          return inFlight.promise;
        }
        return Promise.reject(
          new Error('A fee-bump submission is already in flight for another transaction'),
        );
      }

      const entry = {
        innerHash,
        cancelled: false,
        promise: Promise.resolve() as unknown as Promise<T>,
      };

      const promise = action(innerHash)
        .then((result) => {
          if (entry.cancelled) {
            throw new Error('Fee-bump submission was cancelled');
          }
          bumpCompletedRef.current = { innerHash, result };
          return result;
        })
        .finally(() => {
          if (bumpInFlightRef.current === entry) {
            bumpInFlightRef.current = null;
          }
        });

      entry.promise = promise;
      bumpInFlightRef.current = entry;
      return promise;
    },
    [],
  );

  /**
   * Cancel the in-flight fee-bump attempt (e.g. the original inner tx
   * confirmed while the speed-up prompt was open). The in-flight promise
   * rejects, and no further bump for that inner hash is cached as completed.
   */
  const cancelFeeBump = useCallback((innerHash?: string) => {
    const inFlight = bumpInFlightRef.current;
    if (!inFlight) return;
    if (innerHash !== undefined && inFlight.innerHash !== innerHash) return;
    inFlight.cancelled = true;
    bumpInFlightRef.current = null;
  }, []);

  return Object.assign(submit, {
    submitFeeBump,
    cancelFeeBump,
  });
}
