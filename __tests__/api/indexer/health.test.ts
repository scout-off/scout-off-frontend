/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/indexer/health/route';

const originalFetch = global.fetch;
const originalInternalUrl = process.env.INDEXER_API_URL_INTERNAL;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('GET /api/indexer/health (issue #1827)', () => {
  beforeEach(() => {
    process.env.INDEXER_API_URL_INTERNAL = 'http://indexer.internal:3001';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.INDEXER_API_URL_INTERNAL = originalInternalUrl;
  });

  it('forwards 503 unhealthy gap details instead of returning a generic 502', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse(503, {
        status: 'unhealthy',
        reason:
          'Indexer has 1 unrecovered retention-window gap(s) spanning 4800 ledger(s); backfill via ARCHIVE_RPC_URL required',
        lastLedger: 5000,
        lastUpdated: 1_700_000_000_000,
        ledgerLag: 0,
        gaps: [{ gap_start: 200, gap_end: 5000, status: 'open' }],
        ledgerGapSize: 4800,
        historyIncomplete: true,
      }),
    ) as unknown as typeof fetch;

    const res = await GET(
      new NextRequest('http://localhost/api/indexer/health'),
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({
      status: 'unhealthy',
      reason: expect.stringContaining('retention-window gap'),
      lastLedger: 5000,
      ledgerGapSize: 4800,
      historyIncomplete: true,
      gaps: [{ gap_start: 200, gap_end: 5000, status: 'open' }],
    });
  });

  it('returns 200 ok with historyIncomplete: false once all gaps are closed', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse(200, {
        status: 'ok',
        lastLedger: 5000,
        lastUpdated: 1_700_000_000_000,
        ledgerLag: 1,
        gaps: [{ gap_start: 200, gap_end: 5000, status: 'closed' }],
        ledgerGapSize: 0,
        historyIncomplete: false,
      }),
    ) as unknown as typeof fetch;

    const res = await GET(
      new NextRequest('http://localhost/api/indexer/health'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(body.historyIncomplete).toBe(false);
    expect(body.ledgerGapSize).toBe(0);
  });
});
