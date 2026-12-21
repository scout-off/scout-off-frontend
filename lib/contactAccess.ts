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
 *
 * Gap handling (issue #1827): when the indexer has an open ledger gap,
 * event history is incomplete. Absence of a payment event during a gap MUST
 * NOT be treated as proof that a scout did not pay. `hasPaidForContact`
 * throws `ContactAccessGapError` in this case; the caller should return
 * HTTP 503 "verification unavailable" rather than 404 "not paid".
 */
import { fetchPlayerEvents } from './indexerClient';

/**
 * Thrown when the indexer has an open ledger gap and the scout's payment
 * event was NOT found in the available history. The scout may have paid
 * during the missing range, so access cannot be denied — the caller should
 * surface a "verification temporarily unavailable" message instead.
 */
export class ContactAccessGapError extends Error {
  readonly isGapError = true as const;
  constructor() {
    super(
      'Payment verification is temporarily unavailable due to an indexer history gap',
    );
    this.name = 'ContactAccessGapError';
  }
}

export interface ContactAccessCheck {
  fetchEvents?: typeof fetchPlayerEvents;
  limit?: number;
  /**
   * Optional function that returns true when the indexer has an open ledger
   * gap. When provided, `hasPaidForContact` will throw `ContactAccessGapError`
   * if the scout's payment event is not found and a gap is present.
   * Defaults to a no-op (gap-unaware, pre-#1827 behaviour) so existing
   * callers that don't pass this option are unaffected.
   */
  checkGap?: () => Promise<boolean>;
}

/**
 * Returns true when the indexer holds a `player_contacted` event with
 * `scout === scoutWallet` for `playerId`. Paginates (the player may have
 * many events); follows the indexer's cursor until it reports exhaustion.
 *
 * Throws `ContactAccessGapError` when no payment event is found AND the
 * indexer has an open ledger gap — the absence cannot be treated as proof
 * of non-payment in that case (issue #1827).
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
    if (nextCursor === null) {
      // Exhausted all available history without finding a payment event.
      // If the caller supplied a gap-check function, verify whether the
      // absence might be explained by an indexer gap before returning false.
      if (opts.checkGap) {
        const gapOpen = await opts.checkGap();
        if (gapOpen) throw new ContactAccessGapError();
      }
      return false;
    }
    if (seenCursors.has(nextCursor)) {
      throw new Error('Indexer repeated a player events cursor');
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
}
