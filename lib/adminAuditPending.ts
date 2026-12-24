import type { ReconciliationMismatch } from '@/lib/adminAudit';
import type { AdminAuditStore } from '@/lib/adminAuditStore';

/**
 * A `pending` row (issue #1813) older than this was never confirmed: the
 * browser died between signing and confirm, the admin rejected the
 * signature, or the confirm outbox never drained. Flagged so a human can
 * check whether the action actually happened on-chain.
 */
export const PENDING_STALE_SECONDS = 15 * 60;

export function reconcileStalePending(
  store: Pick<AdminAuditStore, 'getStalePending'>,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): ReconciliationMismatch[] {
  return store.getStalePending(nowSeconds - PENDING_STALE_SECONDS).map((e) => ({
    actionType: e.actionType,
    kind: 'unconfirmed_pending_entry' as const,
    description: `Audit entry #${e.id} was recorded as pending before signing but never confirmed with a transaction hash — verify on-chain whether this action happened.`,
    target: e.target ?? undefined,
  }));
}
