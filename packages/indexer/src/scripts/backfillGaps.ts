/**
 * Operator CLI for recovering recorded indexer retention-window gaps from an
 * archival Soroban RPC endpoint (`ARCHIVE_RPC_URL`, issue #1827).
 *
 * Usage:
 *   ARCHIVE_RPC_URL=https://archive-rpc.example.com \
 *   SOROBAN_RPC_URL=https://soroban-testnet.stellar.org \
 *   CONTRACT_ID=C... \
 *   npx tsx packages/indexer/src/scripts/backfillGaps.ts
 *
 * Optional flags:
 *   --from=<ledger> --to=<ledger>   Explicitly record and backfill a custom range
 */
import { closeStore, initStore } from '../db';
import { createArchiveRpcClient, loadConfigFromEnv } from '../eventPoller';
import { backfillLedgerGap, backfillOpenGaps } from '../gapBackfill';
import { IndexerMetrics } from '../metrics/IndexerMetrics';

function parseArgInt(args: string[], flag: string): number | undefined {
  const prefix = `${flag}=`;
  const match = args.find((a) => a.startsWith(prefix));
  if (!match) return undefined;
  const n = Number.parseInt(match.slice(prefix.length), 10);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${flag} must be a positive integer ledger`);
  }
  return n;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const fromArg = parseArgInt(args, '--from');
  const toArg = parseArgInt(args, '--to');
  if ((fromArg !== undefined) !== (toArg !== undefined)) {
    throw new Error('Both --from and --to must be supplied together');
  }

  const config = loadConfigFromEnv();
  if (!config.archiveRpcUrl) {
    throw new Error(
      'ARCHIVE_RPC_URL is required to backfill retention-window gaps',
    );
  }

  const store = await initStore();
  const archiveRpc = createArchiveRpcClient(config.archiveRpcUrl);
  const metrics = IndexerMetrics.getInstance();

  try {
    if (fromArg !== undefined && toArg !== undefined) {
      if (toArg < fromArg) {
        throw new Error('--to must be greater than or equal to --from');
      }
      await store.recordGap?.(fromArg, toArg);
      const result = await backfillLedgerGap({
        config,
        archiveRpc,
        store,
        metrics,
        gap: { gap_start: fromArg, gap_end: toArg },
      });
      console.log(
        `Backfilled gap [${result.gap.gap_start}, ${result.gap.gap_end}]: ${result.eventsIngested} events across ${result.pagesFetched} pages`,
      );
      return;
    }

    const results = await backfillOpenGaps({
      config,
      archiveRpc,
      store,
      metrics,
    });
    if (results.length === 0) {
      console.log('No open retention-window gaps to backfill.');
      return;
    }
    for (const r of results) {
      console.log(
        `Backfilled gap [${r.gap.gap_start}, ${r.gap.gap_end}]: ${r.eventsIngested} events across ${r.pagesFetched} pages`,
      );
    }
  } finally {
    await closeStore();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Backfill failed:', err);
    process.exit(1);
  });
}
