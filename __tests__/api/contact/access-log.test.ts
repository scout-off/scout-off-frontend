/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/contact/access-log/route';
import { getPlayer } from '@/lib/contract';
import { fetchPlayerEvents } from '@/lib/indexerClient';
import { fetchScoutProfile } from '@/lib/api';
import { getSessionWallet } from '@/lib/session';
import { _resetRateLimitStoreForTests } from '@/lib/rateLimit';

jest.mock('@/lib/contract', () => ({ getPlayer: jest.fn() }));
jest.mock('@/lib/indexerClient', () => ({ fetchPlayerEvents: jest.fn() }));
jest.mock('@/lib/api', () => ({ fetchScoutProfile: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionWallet: jest.fn() }));

const PLAYER = 'GDGXH65ASAZNBPSWMQWO6R4HHT3KQ7VY3DPAQBE2DQGJVSBZL4VAC4AK';
const SCOUT = 'GCCGFUW47T7YAJ74QCG2USO2DUCSLWHFRUYBEVQBQWSOXMD3YUBRERLZ';
const OTHER = 'GBR6LYRKEFYV3MG322FYLED6PLOTEV77KCX6AZSR7V4RV7EJLIWOZJWQ';
const mockGetPlayer = getPlayer as jest.Mock;
const mockFetchEvents = fetchPlayerEvents as jest.Mock;
const mockFetchScoutProfile = fetchScoutProfile as jest.Mock;
const mockGetWallet = getSessionWallet as jest.Mock;

function request(query = '') {
  return new NextRequest(`http://localhost/api/contact/access-log${query}`);
}

beforeEach(() => {
  mockGetPlayer.mockResolvedValue({ id: PLAYER, wallet: PLAYER });
  mockGetWallet.mockReturnValue(PLAYER);
  mockFetchScoutProfile.mockResolvedValue({
    name: 'Alex Scout',
    organisation: 'North Club',
  });
  mockFetchEvents.mockResolvedValue({
    events: [
      {
        id: 12,
        type: 'player_contacted',
        playerId: PLAYER,
        scout: SCOUT,
        validator: null,
        ledger: 123,
        timestamp: 1_700_000_000,
        data: { thread_id: 'thread-1' },
      },
    ],
    nextCursor: null,
  });
  _resetRateLimitStoreForTests();
});

describe('GET /api/contact/access-log', () => {
  it('returns 401 without a session and 403 when the session wallet does not own the player', async () => {
    mockGetWallet.mockReturnValue(null);
    expect((await GET(request(`?playerId=${PLAYER}`))).status).toBe(401);

    mockGetWallet.mockReturnValue(OTHER);
    expect((await GET(request(`?playerId=${PLAYER}`))).status).toBe(403);
    expect(mockFetchEvents).not.toHaveBeenCalled();
  });

  it('returns enriched, paginated player_contacted events for the owning wallet', async () => {
    const response = await GET(
      request(`?playerId=${PLAYER}&limit=7&before=500`),
    );
    expect(response.status).toBe(200);
    expect(mockFetchEvents).toHaveBeenCalledWith(
      PLAYER,
      expect.objectContaining({
        type: 'player_contacted',
        limit: 7,
        before: 500,
      }),
    );
    expect(mockFetchScoutProfile).toHaveBeenCalledWith(SCOUT);
    expect(await response.json()).toMatchObject({
      events: [
        {
          scoutWallet: SCOUT,
          scoutName: 'Alex Scout',
          organisation: 'North Club',
          timestamp: 1_700_000_000,
          ledger: 123,
          threadId: 'thread-1',
          explorerUrl: expect.stringContaining('/ledger/123'),
        },
      ],
      nextCursor: null,
    });
  });

  it('rejects invalid pagination input and bounds page size', async () => {
    expect(
      (await GET(request(`?playerId=${PLAYER}&before=not-a-number`))).status,
    ).toBe(400);

    await GET(request(`?playerId=${PLAYER}&limit=500`));
    expect(mockFetchEvents).toHaveBeenCalledWith(
      PLAYER,
      expect.objectContaining({ limit: 50 }),
    );
  });
});
