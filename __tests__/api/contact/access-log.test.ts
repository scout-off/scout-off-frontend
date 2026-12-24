/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/contact/access-log/route';
import { _resetRateLimitStoreForTests } from '@/lib/rateLimit';

const mockGetSessionWallet = jest.fn();
const mockFetchPlayerEvents = jest.fn();
const mockFetchScoutProfile = jest.fn();

jest.mock('@/lib/session', () => ({
  getSessionWallet: (...args: unknown[]) => mockGetSessionWallet(...args),
}));

jest.mock('@/lib/indexerClient', () => ({
  fetchPlayerEvents: (...args: unknown[]) => mockFetchPlayerEvents(...args),
}));

jest.mock('@/lib/api/scoutsApi', () => ({
  fetchScoutProfile: (...args: unknown[]) => mockFetchScoutProfile(...args),
}));

const PLAYER_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const PLAYER_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBL4C';
const SCOUT_1 = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC5A2';
const SCOUT_2 = 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD4X7';

function makeReq(query = ''): NextRequest {
  return new NextRequest(
    `http://localhost/api/contact/access-log${query ? `?${query}` : ''}`,
    { headers: { 'x-real-ip': '203.0.113.55' } },
  );
}

describe('GET /api/contact/access-log (issue #1830)', () => {
  beforeEach(() => {
    _resetRateLimitStoreForTests();
    mockGetSessionWallet.mockReset();
    mockFetchPlayerEvents.mockReset();
    mockFetchScoutProfile.mockReset();
  });

  it('returns 401 when unauthenticated', async () => {
    mockGetSessionWallet.mockReturnValue(null);
    const res = await GET(makeReq());
    expect(res.status).toBe(401);
  });

  it('returns 403 when another wallet requests a different playerId', async () => {
    mockGetSessionWallet.mockReturnValue(PLAYER_B);
    const res = await GET(makeReq(`playerId=${PLAYER_A}`));
    expect(res.status).toBe(403);
    expect(mockFetchPlayerEvents).not.toHaveBeenCalled();
  });

  it('returns 400 for an invalid playerId format', async () => {
    mockGetSessionWallet.mockReturnValue(PLAYER_A);
    const res = await GET(makeReq('playerId=not-a-stellar-key'));
    expect(res.status).toBe(400);
  });

  it('returns newest-first paginated contact unlocks enriched with scout profile and explorer links', async () => {
    mockGetSessionWallet.mockReturnValue(PLAYER_A);
    mockFetchPlayerEvents.mockResolvedValueOnce({
      events: [
        {
          id: 20,
          type: 'player_contacted',
          playerId: PLAYER_A,
          scout: SCOUT_2,
          validator: null,
          ledger: 500,
          timestamp: 1735700000,
          data: { tx_hash: 'abcdef1234567890' },
        },
        {
          id: 10,
          type: 'player_contacted',
          playerId: PLAYER_A,
          scout: SCOUT_1,
          validator: null,
          ledger: 400,
          timestamp: 1735600000,
          data: {},
        },
      ],
      nextCursor: 400,
    });
    mockFetchScoutProfile.mockImplementation(async (scoutId: string) => {
      if (scoutId === SCOUT_2) {
        return { name: 'Amina Mensah', organisation: 'Accra FC Scouting' };
      }
      throw new Error('profile not found');
    });

    const res = await GET(makeReq(`playerId=${PLAYER_A}&limit=2&before=600`));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');

    expect(mockFetchPlayerEvents).toHaveBeenCalledWith(PLAYER_A, {
      type: 'player_contacted',
      limit: 2,
      before: 600,
    });

    const body = await res.json();
    expect(body.nextCursor).toBe(400);
    expect(body.entries).toEqual([
      {
        id: 20,
        scoutWallet: SCOUT_2,
        scoutName: 'Amina Mensah',
        scoutOrganisation: 'Accra FC Scouting',
        unlockedAt: 1735700000,
        ledger: 500,
        txHash: 'abcdef1234567890',
        explorerUrl: expect.stringContaining('/tx/abcdef1234567890'),
      },
      {
        id: 10,
        scoutWallet: SCOUT_1,
        scoutName: null,
        scoutOrganisation: null,
        unlockedAt: 1735600000,
        ledger: 400,
        txHash: null,
        explorerUrl: expect.stringContaining('/ledger/400'),
      },
    ]);
  });

  it('returns 503 when the indexer query fails', async () => {
    mockGetSessionWallet.mockReturnValue(PLAYER_A);
    mockFetchPlayerEvents.mockRejectedValueOnce(new Error('indexer offline'));

    const res = await GET(makeReq());
    expect(res.status).toBe(503);
  });
});
