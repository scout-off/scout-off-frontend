/** @jest-environment node */
import * as http from 'http';
import { EventStore } from '../eventStore';
import { PgEventStore } from '../pgEventStore';
import { server, _resetAnalyticsCacheForTests } from '../../server';
import type { DecodedEvent } from '../../eventPoller';
import type { EventType } from '../../metrics/IndexerMetrics';

function dayKeyUtc(tsSec: number): string {
  return new Date(tsSec * 1000).toISOString().slice(0, 10);
}

function weekStartKeyUtc(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  const day = d.getUTCDay();
  const diffToMonday = day === 0 ? 6 : day - 1;
  const monday = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate() - diffToMonday,
    ),
  );
  return monday.toISOString().slice(0, 10);
}

function monthKeyUtc(tsSec: number): string {
  return new Date(tsSec * 1000).toISOString().slice(0, 7);
}

function bruteForceFee(e: DecodedEvent): number {
  const data = e.data;
  for (const key of [
    'fee_xlm',
    'amount_xlm',
    e.type === 'player_contacted' ? 'contact_fee_xlm' : 'subscription_fee_xlm',
    'fee',
    'amount',
  ]) {
    const v = data[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))
      return Number(v);
  }
  if (e.type === 'player_contacted') return 1;
  if (e.type === 'scout_subscribed') {
    if (data.tier === 'pro') return 12;
    if (data.tier === 'elite') return 20;
    return 5;
  }
  return 0;
}

describe('Server-side analytics aggregation at >2,000 events per type (issue #1821)', () => {
  let store: EventStore;
  const allEvents: DecodedEvent[] = [];

  beforeAll(() => {
    EventStore.resetInstance();
    store = EventStore.getInstance(':memory:');

    const baseTs = Math.floor(
      new Date('2026-01-01T00:00:00Z').getTime() / 1000,
    );
    const tiers = ['basic', 'pro', 'elite'];
    let ledger = 1;

    const batch: DecodedEvent[] = [];
    // Seed 5,000 events per type (20,000 total) — well past the old 2,000-event cap.
    for (let i = 0; i < 5_000; i++) {
      // Spread across 100 days (spanning multiple months and ISO weeks)
      const ts = baseTs + (i % 100) * 86_400 + (i % 24) * 3_600;
      const playerId = `player-${i % 3_500}`; // include duplicate registrations to test first-seen dedup
      const scout = `GSCOUT${String(i % 1_200).padStart(50, '0')}`;

      batch.push({
        type: 'player_registered' as EventType,
        ledger: ledger++,
        contractVersion: 1,
        timestamp: ts,
        eventId: `pr-${i}`,
        data: { player_id: playerId },
      });

      batch.push({
        type: 'milestone_approved' as EventType,
        ledger: ledger++,
        contractVersion: 1,
        timestamp: ts,
        eventId: `ma-${i}`,
        data: { player_id: playerId, validator: 'GVAL1' },
      });

      batch.push({
        type: 'player_contacted' as EventType,
        ledger: ledger++,
        contractVersion: 1,
        timestamp: ts,
        eventId: `pc-${i}`,
        data:
          i % 5 === 0
            ? { player_id: playerId, scout, fee_xlm: 2.5 }
            : { player_id: playerId, scout },
      });

      batch.push({
        type: 'scout_subscribed' as EventType,
        ledger: ledger++,
        contractVersion: 1,
        timestamp: ts,
        eventId: `ss-${i}`,
        data:
          i % 7 === 0
            ? { scout, tier: tiers[i % 3], amount_xlm: 15 }
            : { scout, tier: tiers[i % 3] },
      });
    }

    allEvents.push(...batch);
    store.insertBatch(batch, { lastLedger: ledger, networkLedger: ledger });
  });

  afterAll(() => {
    EventStore.resetInstance();
  });

  it('matches brute-force weekly counts for 5,000 milestone_approved events', () => {
    const expectedMap = new Map<string, number>();
    for (const e of allEvents) {
      if (e.type !== 'milestone_approved') continue;
      const wk = weekStartKeyUtc(e.timestamp);
      expectedMap.set(wk, (expectedMap.get(wk) ?? 0) + 1);
    }
    const expected = [...expectedMap.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([bucketStart, count]) => ({ bucketStart, count }));

    const actual = store.getAnalyticsTimeseries({
      types: ['milestone_approved'],
      bucket: 'week',
    });

    expect(actual).toEqual(expected);
    const total = actual.reduce((sum, p) => sum + p.count, 0);
    expect(total).toBe(5_000);
  });

  it('matches brute-force first-seen daily distinct counts for 5,000 player_registered events', () => {
    const firstSeen = new Map<string, number>();
    for (const e of allEvents) {
      if (e.type !== 'player_registered') continue;
      const pid = e.data.player_id as string;
      const prev = firstSeen.get(pid);
      if (prev === undefined || e.timestamp < prev) {
        firstSeen.set(pid, e.timestamp);
      }
    }
    const perDay = new Map<string, number>();
    for (const ts of firstSeen.values()) {
      const day = dayKeyUtc(ts);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    const expected = [...perDay.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([bucketStart, count]) => ({ bucketStart, count }));

    const actual = store.getAnalyticsTimeseries({
      types: ['player_registered'],
      bucket: 'day',
      distinct: 'first_seen',
    });

    expect(actual).toEqual(expected);
    expect(actual.reduce((sum, p) => sum + p.count, 0)).toBe(3_500);
  });

  it('matches brute-force daily & monthly fee sums for 5,000 contacts and 5,000 subscriptions', () => {
    const expectedContactDaily = new Map<
      string,
      { count: number; sumXlm: number }
    >();
    const expectedSubMonthly = new Map<
      string,
      { count: number; sumXlm: number }
    >();

    for (const e of allEvents) {
      if (e.type === 'player_contacted') {
        const day = dayKeyUtc(e.timestamp);
        const cur = expectedContactDaily.get(day) ?? { count: 0, sumXlm: 0 };
        cur.count += 1;
        cur.sumXlm += bruteForceFee(e);
        expectedContactDaily.set(day, cur);
      } else if (e.type === 'scout_subscribed') {
        const mon = monthKeyUtc(e.timestamp);
        const cur = expectedSubMonthly.get(mon) ?? { count: 0, sumXlm: 0 };
        cur.count += 1;
        cur.sumXlm += bruteForceFee(e);
        expectedSubMonthly.set(mon, cur);
      }
    }

    const actualContacts = store.getAnalyticsTimeseries({
      types: ['player_contacted'],
      bucket: 'day',
    });
    const actualSubs = store.getAnalyticsTimeseries({
      types: ['scout_subscribed'],
      bucket: 'month',
    });

    expect(actualContacts).toEqual(
      [...expectedContactDaily.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([bucketStart, { count, sumXlm }]) => ({
          bucketStart,
          count,
          sumXlm: Number(sumXlm.toFixed(7)),
        })),
    );
    expect(actualSubs).toEqual(
      [...expectedSubMonthly.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([bucketStart, { count, sumXlm }]) => ({
          bucketStart,
          count,
          sumXlm: Number(sumXlm.toFixed(7)),
        })),
    );
  });

  it('matches brute-force headline KPI totals across all 20,000 seeded events', () => {
    const totals = store.getAnalyticsTotals();
    expect(totals.playersTotal).toBe(3_500);
    expect(totals.scoutsTotal).toBe(1_200);
    expect(totals.milestonesApprovedTotal).toBe(5_000);
    expect(totals.contactsTotal).toBe(5_000);
    expect(totals.subscriptionsTotal).toBe(5_000);

    const expectedContactFees = allEvents
      .filter((e) => e.type === 'player_contacted')
      .reduce((s, e) => s + bruteForceFee(e), 0);
    const expectedSubFees = allEvents
      .filter((e) => e.type === 'scout_subscribed')
      .reduce((s, e) => s + bruteForceFee(e), 0);

    expect(totals.totalContactFeesXlm).toBeCloseTo(expectedContactFees, 5);
    expect(totals.totalSubscriptionsXlm).toBeCloseTo(expectedSubFees, 5);
    expect(totals.totalRevenueXlm).toBeCloseTo(
      expectedContactFees + expectedSubFees,
      5,
    );
  });

  it('supports scout-scoped monthly spending aggregates', () => {
    const targetScout = `GSCOUT${String(42).padStart(50, '0')}`;
    const expected = new Map<string, { count: number; sumXlm: number }>();
    for (const e of allEvents) {
      if (e.type !== 'player_contacted' || e.data.scout !== targetScout)
        continue;
      const mon = monthKeyUtc(e.timestamp);
      const cur = expected.get(mon) ?? { count: 0, sumXlm: 0 };
      cur.count += 1;
      cur.sumXlm += bruteForceFee(e);
      expected.set(mon, cur);
    }

    const actual = store.getAnalyticsTimeseries({
      types: ['player_contacted'],
      bucket: 'month',
      scout: targetScout,
    });
    expect(actual).toEqual(
      [...expected.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([bucketStart, { count, sumXlm }]) => ({
          bucketStart,
          count,
          sumXlm: Number(sumXlm.toFixed(7)),
        })),
    );
  });

  it('serves /analytics/timeseries and /analytics/totals over HTTP with 60s caching and dramatically smaller payloads', async () => {
    _resetAnalyticsCacheForTests();

    const listenPort = await new Promise<number>((resolve) => {
      server.listen(0, () => {
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });

    const get = (path: string) =>
      new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
        raw: string;
        body: any;
      }>((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${listenPort}${path}`, (res) => {
            let raw = '';
            res.on('data', (chunk) => {
              raw += chunk;
            });
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                raw,
                body: raw ? JSON.parse(raw) : null,
              });
            });
          })
          .on('error', reject);
      });

    try {
      const tsRes = await get(
        '/analytics/timeseries?type=milestone_approved&bucket=week',
      );
      expect(tsRes.status).toBe(200);
      expect(tsRes.headers['cache-control']).toBe('public, max-age=60');
      expect(tsRes.body.timezone).toBe('UTC');
      expect(
        tsRes.body.series.reduce(
          (sum: number, p: { count: number }) => sum + p.count,
          0,
        ),
      ).toBe(5_000);

      // Compare payload size vs raw 5,000 events
      const rawEventsPayloadBytes = Buffer.byteLength(
        JSON.stringify(
          allEvents.filter((e) => e.type === 'milestone_approved'),
        ),
      );
      const aggregatePayloadBytes = Buffer.byteLength(tsRes.raw);
      expect(aggregatePayloadBytes).toBeLessThan(rawEventsPayloadBytes / 100);

      const totalsRes = await get('/analytics/totals');
      expect(totalsRes.status).toBe(200);
      expect(totalsRes.headers['cache-control']).toBe('public, max-age=60');
      expect(totalsRes.body.playersTotal).toBe(3_500);
      expect(totalsRes.body.milestonesApprovedTotal).toBe(5_000);

      // Validation errors
      const badType = await get('/analytics/timeseries?type=not_a_real_type');
      expect(badType.status).toBe(400);
      const badBucket = await get(
        '/analytics/timeseries?type=milestone_approved&bucket=year',
      );
      expect(badBucket.status).toBe(400);
      const badRange = await get(
        '/analytics/timeseries?type=milestone_approved&from=200&to=100',
      );
      expect(badRange.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('PgEventStore analytics SQL generation (issue #1821)', () => {
  it('creates idx_events_type_timestamp and queries UTC time buckets + totals in Postgres SQL', async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('GROUP BY "bucketStart"')) {
        return {
          rows: [{ bucketStart: '2026-01', count: 42, sumXlm: 120.5 }],
        };
      }
      if (sql.includes('GROUP BY event_type')) {
        return {
          rows: [
            { event_type: 'player_registered', count: 10 },
            { event_type: 'milestone_approved', count: 25 },
            { event_type: 'player_contacted', count: 42 },
            { event_type: 'scout_subscribed', count: 8 },
          ],
        };
      }
      if (sql.includes('players_total')) {
        return { rows: [{ players_total: 10, scouts_total: 6 }] };
      }
      return { rows: [] };
    });
    const pgStore = new PgEventStore({
      query,
      connect: jest.fn(),
    });

    await pgStore.init();
    expect(query.mock.calls[0][0]).toContain('idx_events_type_timestamp');

    const series = await pgStore.getAnalyticsTimeseries({
      types: ['player_contacted'],
      bucket: 'month',
      from: 1000,
      to: 2000,
      scout: 'GSCOUT1',
    });
    expect(series).toEqual([
      { bucketStart: '2026-01', count: 42, sumXlm: 120.5 },
    ]);
    const tsSql = query.mock.calls[1][0] as string;
    expect(tsSql).toContain("AT TIME ZONE 'UTC'");
    expect(tsSql).toContain('YYYY-MM');

    const totals = await pgStore.getAnalyticsTotals();
    expect(totals.playersTotal).toBe(10);
    expect(totals.scoutsTotal).toBe(6);
    expect(totals.milestonesApprovedTotal).toBe(25);
  });
});
