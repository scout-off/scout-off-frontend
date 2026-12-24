import * as http from 'http';
import { nativeToScVal } from '@stellar/stellar-sdk';
import {
  pollOnce,
  type PollerConfig,
  type RawEvent,
  type RpcClient,
} from '../eventPoller';
import { backfillOpenGaps } from '../gapBackfill';
import { EventStore } from '../db/eventStore';
import { PgEventStore, type PgPool } from '../db/pgEventStore';
import {
  getLedgerGaps,
  getLedgerGapSize,
  resetLedgerState,
  updateLastLedger,
} from '../ledgerTracker';
import { IndexerMetrics } from '../metrics/IndexerMetrics';
import {
  computeHealthReason,
  computeHealthStatus,
  server,
  setPollerState,
} from '../server';

function baseConfig(overrides: Partial<PollerConfig> = {}): PollerConfig {
  return {
    rpcUrl: 'https://soroban-testnet.stellar.org',
    contractId: 'CTESTCONTRACT123',
    networkPassphrase: 'Test SDF Network ; September 2015',
    pollIntervalMs: 5000,
    startLedger: 100,
    contractVersion: 1,
    ...overrides,
  };
}

function makeRawEvent(
  eventName: string,
  payload: Record<string, unknown>,
  opts: { ledger?: number; id?: string } = {},
): RawEvent {
  return {
    ledger: opts.ledger ?? 500,
    ledgerClosedAt: '2026-12-19T12:00:00Z',
    topic: [nativeToScVal(eventName, { type: 'symbol' })],
    value: nativeToScVal(payload),
    ...(opts.id ? { id: opts.id } : {}),
  };
}

async function httpGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${port}${path}`, { headers }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      })
      .on('error', reject);
  });
}

describe('Indexer retention-window gap detection & recovery (issue #1827)', () => {
  let store: EventStore;
  let port: number;

  beforeAll(async () => {
    port = await new Promise<number>((resolve) => {
      server.listen(0, () => {
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });
  });

  afterAll(async () => {
    setPollerState(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    EventStore.resetInstance();
    IndexerMetrics.resetInstance();
    resetLedgerState();
    store = EventStore.getInstance(':memory:');
    updateLastLedger(99);
    setPollerState({ stop: jest.fn(async () => {}), isRunning: () => true });
  });

  afterEach(() => {
    EventStore.resetInstance();
    IndexerMetrics.resetInstance();
    resetLedgerState();
    setPollerState(null);
  });

  it('records a durable gap, marks /health 503 unhealthy with reason, and exposes indexer_ledger_gap_size on outage > retention', async () => {
    const rpc: jest.Mocked<RpcClient> = {
      getLatestLedger: jest
        .fn()
        .mockResolvedValue({ sequence: 20_000, oldestLedger: 12_000 }),
      getEvents: jest.fn(),
    };
    const metrics = IndexerMetrics.getInstance();

    // Cursor at 100 is far older than RPC oldestLedger 12_000 (simulates >7d outage).
    const nextCursor = await pollOnce(baseConfig(), rpc, metrics, 100, store);
    expect(nextCursor).toBe(12_000);
    expect(rpc.getEvents).not.toHaveBeenCalled();

    // Gap persisted in both ledgerTracker and SQLite ledger_gaps table.
    expect(getLedgerGaps()).toEqual([
      expect.objectContaining({
        gap_start: 100,
        gap_end: 12_000,
        status: 'open',
      }),
    ]);
    expect(store.getGaps('open')).toEqual([
      expect.objectContaining({
        gap_start: 100,
        gap_end: 12_000,
        status: 'open',
      }),
    ]);
    expect(getLedgerGapSize()).toBe(11_900);

    // /health returns 503 unhealthy with reason, gaps, and historyIncomplete: true.
    const healthRes = await httpGet(port, '/health');
    expect(healthRes.status).toBe(503);
    const health = JSON.parse(healthRes.text);
    expect(health.status).toBe('unhealthy');
    expect(health.reason).toContain('retention-window gap');
    expect(health.historyIncomplete).toBe(true);
    expect(health.ledgerGapSize).toBe(11_900);
    expect(health.gaps).toEqual([
      { gap_start: 100, gap_end: 12_000, status: 'open' },
    ]);

    // /metrics exposes Prometheus gauge indexer_ledger_gap_size.
    const metricsRes = await httpGet(port, '/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.text).toContain('# TYPE indexer_ledger_gap_size gauge');
    expect(metricsRes.text).toContain('indexer_ledger_gap_size 11900');
    expect(metricsRes.text).toContain('scoutoff_indexer_healthy 0');
  });

  it('backfills the gap automatically when archiveRpc is configured and returns /health to 200 ok', async () => {
    const primaryRpc: jest.Mocked<RpcClient> = {
      getLatestLedger: jest.fn().mockResolvedValue({ sequence: 5000 }),
      getEvents: jest
        .fn()
        .mockRejectedValueOnce(new Error('start is before oldest ledger: 4500'))
        .mockResolvedValueOnce({ latestLedger: 5000, events: [] }),
    };
    const archiveRpc: jest.Mocked<RpcClient> = {
      getLatestLedger: jest.fn().mockResolvedValue({ sequence: 5000 }),
      getEvents: jest
        .fn()
        .mockResolvedValueOnce({
          latestLedger: 5000,
          events: [
            makeRawEvent(
              'player_contacted',
              {
                player_id: 'GPLAYER1',
                scout: 'GSCOUT1',
              },
              { ledger: 1200, id: '1200-0' },
            ),
          ],
        })
        .mockResolvedValueOnce({
          latestLedger: 5000,
          events: [],
        }),
    };
    const metrics = IndexerMetrics.getInstance();

    const nextCursor = await pollOnce(
      baseConfig({ archiveRpcUrl: 'https://archive.example.com' }),
      primaryRpc,
      metrics,
      200,
      store,
      archiveRpc,
    );

    expect(nextCursor).toBe(4500);
    expect(archiveRpc.getEvents).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 200 }),
    );

    // Next normal poll catches up from 4500 to tip 5000.
    const caughtUpCursor = await pollOnce(
      baseConfig({ archiveRpcUrl: 'https://archive.example.com' }),
      primaryRpc,
      metrics,
      nextCursor,
      store,
      archiveRpc,
    );
    expect(caughtUpCursor).toBe(5001);

    // Missed payment proof event was backfilled into the event store!
    const { events } = store.getEvents({ type: 'player_contacted' });
    expect(events).toHaveLength(1);
    expect(events[0].ledger).toBe(1200);
    expect(events[0].scout).toBe('GSCOUT1');

    // Gap is closed, metric is 0, and /health returns 200 ok!
    expect(store.getGaps('closed')).toEqual([
      expect.objectContaining({
        gap_start: 200,
        gap_end: 4500,
        status: 'closed',
      }),
    ]);
    expect(getLedgerGapSize()).toBe(0);

    const healthRes = await httpGet(port, '/health');
    expect(healthRes.status).toBe(200);
    const health = JSON.parse(healthRes.text);
    expect(health.status).toBe('ok');
    expect(health.historyIncomplete).toBe(false);
    expect(health.ledgerGapSize).toBe(0);

    const metricsRes = await httpGet(port, '/metrics');
    expect(metricsRes.text).toContain('indexer_ledger_gap_size 0');
    expect(metricsRes.text).toContain('scoutoff_indexer_healthy 1');
  });

  it('recovers previously recorded open gaps via backfillOpenGaps and reverts to open if archive fails', async () => {
    store.recordGap(300, 900);

    const failingArchive: jest.Mocked<RpcClient> = {
      getLatestLedger: jest.fn(),
      getEvents: jest.fn().mockRejectedValue(new Error('archive timeout')),
    };

    await expect(
      backfillOpenGaps({
        config: baseConfig(),
        archiveRpc: failingArchive,
        store,
      }),
    ).rejects.toThrow('archive timeout');

    // Reverted back to open so health stays unhealthy.
    expect(store.getGaps('open')).toHaveLength(1);
    expect((await httpGet(port, '/health')).status).toBe(503);

    const healthyArchive: jest.Mocked<RpcClient> = {
      getLatestLedger: jest.fn(),
      getEvents: jest
        .fn()
        .mockResolvedValueOnce({
          latestLedger: 1000,
          events: [
            makeRawEvent(
              'player_registered',
              { player_id: 'p-archived', wallet: 'GARCH', ipfs_hash: 'QmArch' },
              { ledger: 600, id: '600-0' },
            ),
          ],
        })
        .mockResolvedValueOnce({ latestLedger: 1000, events: [] }),
    };

    const results = await backfillOpenGaps({
      config: baseConfig(),
      archiveRpc: healthyArchive,
      store,
    });
    expect(results).toHaveLength(1);
    expect(results[0].eventsIngested).toBe(1);
    expect(results[0].gap.status).toBe('closed');
    expect(store.getGaps('open')).toHaveLength(0);
    expect((await httpGet(port, '/health')).status).toBe(200);
  });

  it('computeHealthStatus & computeHealthReason flag open gaps as unhealthy', () => {
    const input = {
      now: 1_000_000,
      startedAt: 990_000,
      lastIngestedAt: 999_000,
      pollerRunning: true,
      pollerHealthy: true,
      ledgerLag: 0,
      openGapCount: 1,
      openGapSize: 5000,
    };
    expect(computeHealthStatus(input)).toBe('unhealthy');
    expect(computeHealthReason(input)).toContain('5000 ledger(s)');
  });

  it('PgEventStore persists and transitions ledger_gaps rows', async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const pool: PgPool = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        if (
          sql.includes('INSERT INTO ledger_gaps') &&
          sql.includes('RETURNING')
        ) {
          return {
            rows: [
              {
                gap_start: '100',
                gap_end: '5000',
                status: 'open',
                detected_at: '1700000000000',
                resolved_at: null,
              },
            ],
          };
        }
        if (sql.includes('SELECT gap_start')) {
          return {
            rows: [
              {
                gap_start: '100',
                gap_end: '5000',
                status: 'closed',
                detected_at: '1700000000000',
                resolved_at: '1700000005000',
              },
            ],
          };
        }
        return { rows: [] };
      }),
      connect: jest.fn(),
    };
    const pgStore = new PgEventStore(pool);
    const recorded = await pgStore.recordGap(100, 5000, 1700000000000);
    expect(recorded).toEqual({
      gap_start: 100,
      gap_end: 5000,
      status: 'open',
      detectedAt: 1700000000000,
      resolvedAt: null,
    });

    await pgStore.updateGapStatus(100, 5000, 'closed', 1700000005000);
    const gaps = await pgStore.getGaps('closed');
    expect(gaps).toEqual([
      {
        gap_start: 100,
        gap_end: 5000,
        status: 'closed',
        detectedAt: 1700000000000,
        resolvedAt: 1700000005000,
      },
    ]);
    expect(calls.some((c) => c.sql.includes('ledger_gaps'))).toBe(true);
  });
});
