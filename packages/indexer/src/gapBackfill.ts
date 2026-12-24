/**
 * gapBackfill — recovers missed Soroban contract events across recorded
 * retention-window gaps using a configurable archival RPC endpoint
 * (`ARCHIVE_RPC_URL`, issue #1827).
 *
 * Used both automatically by `eventPoller.ts` when `ARCHIVE_RPC_URL` is set
 * and manually by the operator CLI (`packages/indexer/src/scripts/backfillGaps.ts`).
 */
import type { IndexerStore } from './db/eventStore';
import {
  decodeEvent,
  type DecodedEvent,
  type PollerConfig,
  type RpcClient,
} from './eventPoller';
import {
  getOpenLedgerGaps,
  updateLedgerGapStatus,
  type LedgerGap,
} from './ledgerTracker';
import { logger } from './logger';
import { IndexerMetrics } from './metrics/IndexerMetrics';

export interface BackfillGapOptions {
  config: PollerConfig;
  archiveRpc: RpcClient;
  store: IndexerStore;
  metrics?: IndexerMetrics;
  gap: Pick<LedgerGap, 'gap_start' | 'gap_end'>;
  /** Safety cap on archive RPC pages per gap (default 10_000). */
  maxPages?: number;
}

export interface BackfillGapResult {
  gap: LedgerGap;
  eventsIngested: number;
  pagesFetched: number;
}

const DEFAULT_MAX_PAGES = 10_000;

/**
 * Replays events for a single retention gap `[gap_start, gap_end]` from
 * `archiveRpc` into `store`, transitioning the gap `open` -> `backfilling` ->
 * `closed`. If archival replay fails partway through, the gap is returned to
 * `open` so health remains `unhealthy` and operators/retries can resume safely
 * (ingestion is idempotent on `event_id`).
 */
export async function backfillLedgerGap(
  opts: BackfillGapOptions,
): Promise<BackfillGapResult> {
  const { config, archiveRpc, store, gap } = opts;
  const metrics = opts.metrics ?? IndexerMetrics.getInstance();
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;

  const { gap_start: gapStart, gap_end: gapEnd } = gap;
  updateLedgerGapStatus(gapStart, gapEnd, 'backfilling', null);
  await store.updateGapStatus?.(gapStart, gapEnd, 'backfilling', null);

  let cursor = gapStart;
  let pagesFetched = 0;
  let eventsIngested = 0;

  try {
    while (cursor <= gapEnd && pagesFetched < maxPages) {
      pagesFetched += 1;
      const res = await archiveRpc.getEvents({
        startLedger: cursor,
        filters: [{ type: 'contract', contractIds: [config.contractId] }],
        limit: 100,
      });

      const decodedBatch: DecodedEvent[] = [];
      let maxSeenLedger = cursor - 1;
      let passedGapEnd = false;

      for (const raw of res.events) {
        if (raw.ledger > gapEnd) {
          passedGapEnd = true;
          break;
        }
        if (raw.ledger > maxSeenLedger) {
          maxSeenLedger = raw.ledger;
        }
        try {
          const event = decodeEvent(raw, config.contractVersion);
          JSON.stringify(event.data);
          decodedBatch.push(event);
        } catch {
          metrics.recordFailure(0);
        }
      }

      if (decodedBatch.length > 0) {
        const inserted = await store.insertBatch(decodedBatch, {
          lastLedger: Math.max(maxSeenLedger, 0),
          networkLedger: Math.max(res.latestLedger, gapEnd),
        });
        eventsIngested += inserted;
        for (const event of decodedBatch) {
          metrics.recordSuccess(
            event.type,
            0,
            JSON.stringify(event.data).length,
          );
        }
      }

      if (passedGapEnd || res.events.length === 0) {
        break;
      }

      const nextCursor =
        maxSeenLedger >= cursor ? maxSeenLedger + 1 : cursor + 1;
      if (nextCursor > gapEnd) {
        break;
      }
      cursor = nextCursor;
    }

    const resolvedAt = Date.now();
    const closed = updateLedgerGapStatus(
      gapStart,
      gapEnd,
      'closed',
      resolvedAt,
    ) ?? {
      gap_start: gapStart,
      gap_end: gapEnd,
      status: 'closed' as const,
      resolvedAt,
    };
    await store.updateGapStatus?.(gapStart, gapEnd, 'closed', resolvedAt);

    const remainingStoreGaps = (await store.getGaps?.()) ?? [];
    const hasOpenStoreGaps = remainingStoreGaps.some(
      (g) => g.status !== 'closed',
    );
    if (!hasOpenStoreGaps && getOpenLedgerGaps().length === 0) {
      metrics.clearRetentionWindowGap();
      metrics.markHealthy();
    }

    logger.info('Backfilled retention-window gap from archival RPC', {
      gapStart,
      gapEnd,
      eventsIngested,
      pagesFetched,
    });

    return { gap: closed, eventsIngested, pagesFetched };
  } catch (err) {
    updateLedgerGapStatus(gapStart, gapEnd, 'open', null);
    await store.updateGapStatus?.(gapStart, gapEnd, 'open', null);
    logger.error('Failed to backfill retention-window gap from archival RPC', {
      gapStart,
      gapEnd,
      err,
    });
    throw err;
  }
}

/**
 * Backfills all currently open or interrupted (`backfilling`) gaps recorded in
 * the store or in-memory tracker.
 */
export async function backfillOpenGaps(opts: {
  config: PollerConfig;
  archiveRpc: RpcClient;
  store: IndexerStore;
  metrics?: IndexerMetrics;
}): Promise<BackfillGapResult[]> {
  const byKey = new Map<string, LedgerGap>();
  const storeGaps = (await opts.store.getGaps?.()) ?? [];
  for (const g of [...storeGaps, ...getOpenLedgerGaps()]) {
    if (g.status !== 'closed') {
      byKey.set(`${g.gap_start}:${g.gap_end}`, g);
    }
  }

  const ordered = Array.from(byKey.values()).sort(
    (a, b) => a.gap_start - b.gap_start || a.gap_end - b.gap_end,
  );

  const results: BackfillGapResult[] = [];
  for (const gap of ordered) {
    results.push(
      await backfillLedgerGap({
        config: opts.config,
        archiveRpc: opts.archiveRpc,
        store: opts.store,
        metrics: opts.metrics,
        gap,
      }),
    );
  }
  return results;
}
