/**
 * Payment-proof gate for contact-detail release (issue #1301).
 *
 * The release route (`GET /api/contact/[playerId]`) serves decrypted
 * contact details ONLY when the requesting scout has a `player_contacted`
 * event for that player in the indexer — i.e. they actually paid on-chain.
 * This module encapsulates that check so the route stays thin and the rule
 * is unit-testable without HTTP.
 *
 * Indistinguishability note: callers must return 404 (not 403) whether the
 * vault row is missing OR the payment proof is missing, so an unpaid scout
 * cannot probe which players have uploaded contact details.
 */
import {
  fetchIndexerHealth,
  fetchPlayerEvents,
  type IndexerHealth,
  type IndexerLedgerGap,
} from './indexerClient';

export interface ContactAccessCheck {
  fetchEvents?: typeof fetchPlayerEvents;
  fetchHealth?: () => Promise<IndexerHealth | null>;
  limit?: number;
}

/**
 * Thrown when no `player_contacted` event is found AND the indexer currently
 * has an unrecovered retention-window gap (issue #1827). Absence of an event
 * cannot prove non-payment while history is incomplete, so callers must
 * surface a retryable "verification unavailable" response with a support
 * message instead of denying access.
 */
export class ContactVerificationUnavailableError extends Error {
  readonly code = 'VERIFICATION_UNAVAILABLE' as const;
  readonly gaps: IndexerLedgerGap[];

  constructor(message: string, gaps: IndexerLedgerGap[] = []) {
    super(message);
    this.name = 'ContactVerificationUnavailableError';
    this.gaps = gaps;
  }
}

export function getOpenIndexerGaps(
  health: Partial<IndexerHealth> | null | undefined,
): IndexerLedgerGap[] {
  if (!health || !Array.isArray(health.gaps)) return [];
  return health.gaps.filter((g) => g.status !== 'closed');
}

export function hasOpenIndexerGap(
  health: Partial<IndexerHealth> | null | undefined,
): boolean {
  if (!health) return false;
  if (health.historyIncomplete === true) return true;
  if (typeof health.ledgerGapSize === 'number' && health.ledgerGapSize > 0) {
    return true;
  }
  return getOpenIndexerGaps(health).length > 0;
}

/**
 * Returns true when the indexer holds a `player_contacted` event with
 * `scout === scoutWallet` for `playerId`. Paginates (the player may have
 * many events); follows the indexer's cursor until it reports exhaustion.
 *
 * Fail-safe (issue #1827): if no matching event is found, verifies that the
 * indexer has no open retention-window gaps before returning `false`. If a
 * gap is present, throws `ContactVerificationUnavailableError` so a scout who
 * paid during the missed ledgers is never falsely treated as unpaid.
 */
export async function hasPaidForContact(
  scoutWallet: string,
  playerId: string,
  opts: ContactAccessCheck = {},
): Promise<boolean> {
  const fetchEvents = opts.fetchEvents ?? fetchPlayerEvents;
  const limit = opts.limit ?? 200;
  let cursor: number | undefined;
  const seenCursors = new Set<number>();

  while (true) {
    const { events, nextCursor } = await fetchEvents(playerId, {
      type: 'player_contacted',
      limit,
      before: cursor,
    });
    if (
      events.some(
        (event) =>
          event.type === 'player_contacted' && event.scout === scoutWallet,
      )
    ) {
      return true;
    }
    if (nextCursor === null) break;
    if (seenCursors.has(nextCursor)) {
      throw new Error('Indexer repeated a player events cursor');
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  const healthFetcher =
    opts.fetchHealth ??
    (!opts.fetchEvents && typeof fetchIndexerHealth === 'function'
      ? fetchIndexerHealth
      : undefined);

  if (healthFetcher) {
    const health = await healthFetcher();
    if (hasOpenIndexerGap(health)) {
      const openGaps = getOpenIndexerGaps(health);
      throw new ContactVerificationUnavailableError(
        health?.reason ||
          'Indexer history is incomplete due to a retention-window gap',
        openGaps,
      );
    }
  }

  return false;
}
