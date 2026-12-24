/** @jest-environment node */
import { generateKeyPairSync } from 'node:crypto';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/cv/vc/route';
import { getPlayer, getMilestoneHistory } from '@/lib/contract';
import { fetchPlayerEvents } from '@/lib/indexerClient';
import { getSessionWallet } from '@/lib/session';
import { verifyMilestoneCredential } from '@/lib/verifiableCredentials';
import { _resetRateLimitStoreForTests } from '@/lib/rateLimit';

jest.mock('@/lib/contract', () => ({
  getPlayer: jest.fn(),
  getMilestoneHistory: jest.fn(),
}));
jest.mock('@/lib/indexerClient', () => ({
  fetchPlayerEvents: jest.fn(),
}));
jest.mock('@/lib/session', () => ({
  getSessionWallet: jest.fn(),
}));

const WALLET = 'GDGXH65ASAZNBPSWMQWO6R4HHT3KQ7VY3DPAQBE2DQGJVSBZL4VAC4AK';
const milestone = {
  id: 'm1',
  description: 'Scored a goal',
  evidenceHash: 'bafy-proof',
  validator: WALLET,
  timestamp: 1_700_000_000,
};
const mockGetPlayer = getPlayer as jest.Mock;
const mockGetMilestones = getMilestoneHistory as jest.Mock;
const mockFetchEvents = fetchPlayerEvents as jest.Mock;
const mockGetWallet = getSessionWallet as jest.Mock;

function request(body: unknown) {
  return new NextRequest('http://localhost/api/cv/vc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  const pair = generateKeyPairSync('ed25519');
  process.env.CV_SIGNING_SECRET = pair.privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  process.env.CV_SIGNING_PUBLIC_KEY = pair.publicKey
    .export({ type: 'spki', format: 'pem' })
    .toString();
  process.env.CV_SIGNING_KEY_ID = 'test-key';
  mockGetPlayer.mockResolvedValue({ id: 'player-1', wallet: WALLET });
  mockGetMilestones.mockResolvedValue([milestone]);
  mockFetchEvents.mockResolvedValue({
    events: [{ type: 'milestone_approved', data: { milestone_id: 'm1' } }],
    nextCursor: null,
  });
  mockGetWallet.mockReturnValue(WALLET);
  _resetRateLimitStoreForTests();
});

afterAll(() => {
  delete process.env.CV_SIGNING_SECRET;
  delete process.env.CV_SIGNING_PUBLIC_KEY;
  delete process.env.CV_SIGNING_KEY_ID;
});

describe('POST /api/cv/vc', () => {
  it('requires explicit consent and the authenticated player wallet', async () => {
    expect((await POST(request({ playerId: 'player-1' }))).status).toBe(400);
    mockGetWallet.mockReturnValue(
      'GCCGFUW47T7YAJ74QCG2USO2DUCSLWHFRUYBEVQBQWSOXMD3YUBRERLZ',
    );
    expect(
      (await POST(request({ playerId: 'player-1', consent: true }))).status,
    ).toBe(403);
  });

  it('issues credentials only for milestones confirmed approved and active', async () => {
    const response = await POST(
      request({ playerId: 'player-1', consent: true }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.credentials).toHaveLength(1);
    expect(verifyMilestoneCredential(body.credentials[0])).toBe(true);

    mockGetMilestones.mockResolvedValueOnce([]);
    mockFetchEvents.mockResolvedValueOnce({
      events: [
        { type: 'milestone_revoked', data: { milestone_id: 'm1' } },
        { type: 'milestone_approved', data: { milestone_id: 'm1' } },
      ],
      nextCursor: null,
    });
    const revokedResponse = await POST(
      request({ playerId: 'player-1', consent: true }),
    );
    expect(revokedResponse.status).toBe(200);
    expect((await revokedResponse.json()).credentials).toEqual([]);
  });

  it('fails closed when chain and indexed approval state disagree', async () => {
    mockFetchEvents.mockResolvedValueOnce({
      events: [
        { type: 'milestone_revoked', data: { milestone_id: 'm1' } },
        { type: 'milestone_approved', data: { milestone_id: 'm1' } },
      ],
      nextCursor: null,
    });
    const response = await POST(
      request({ playerId: 'player-1', consent: true }),
    );
    expect(response.status).toBe(503);
    expect((await response.json()).credentials).toBeUndefined();
  });
});
