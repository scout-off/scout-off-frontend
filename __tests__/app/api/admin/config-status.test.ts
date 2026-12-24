/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/admin/config-status/route';

// The route is admin-gated; these tests cover the payload, not the auth gate.
jest.mock('@/lib/adminAuth', () => ({ requireAdminWallet: () => true }));

describe('Config Status API', () => {
  const originalEnv = process.env;

  beforeAll(() => {
    process.env = { ...originalEnv };
    process.env.NEXT_PUBLIC_CONTRACT_ID = 'test-contract';
    process.env.NEXT_PUBLIC_NETWORK = 'testnet';
    // Explicitly unset (rather than rely on the ambient environment lacking
    // it) so this assertion holds in CI, which sets a PINATA_API_KEY
    // placeholder at the workflow level for unrelated build steps.
    delete process.env.PINATA_API_KEY;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('returns presence information for all config variables', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/admin/config-status'),
    );
    const data = await response.json();
    expect(Array.isArray(data)).toBe(true);
    const names = data.map((d: any) => d.name);
    expect(names).toContain('NEXT_PUBLIC_CONTRACT_ID');
    expect(names).toContain('NEXT_PUBLIC_NETWORK');
    const contractEntry = data.find(
      (d: any) => d.name === 'NEXT_PUBLIC_CONTRACT_ID',
    );
    expect(contractEntry.present).toBe(true);
    const networkEntry = data.find(
      (d: any) => d.name === 'NEXT_PUBLIC_NETWORK',
    );
    expect(networkEntry.present).toBe(true);
    const pinataEntry = data.find((d: any) => d.name === 'PINATA_API_KEY');
    expect(pinataEntry.present).toBe(false);
    expect(data.find((d: any) => d.name === 'PINNING: pinata')).toMatchObject({
      present: false,
      pinning: { status: 'not_configured' },
    });
  });

  it('flags RATE_LIMIT_REDIS as required and missing when production runs without Redis', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
    const prevToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    Object.defineProperty(process.env, 'NODE_ENV', {
      value: 'production',
      configurable: true,
    });
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    try {
      const response = await GET(
        new NextRequest('http://localhost/api/admin/config-status'),
      );
      const data = await response.json();
      const redisStatus = data.find((d: any) => d.name === 'RATE_LIMIT_REDIS');
      expect(redisStatus).toMatchObject({
        name: 'RATE_LIMIT_REDIS',
        required: true,
        present: false,
        rateLimitRedis: {
          configured: false,
          partial: false,
          productionWithoutRedis: true,
        },
      });
    } finally {
      Object.defineProperty(process.env, 'NODE_ENV', {
        value: prevNodeEnv,
        configurable: true,
      });
      if (prevUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
      if (prevToken !== undefined)
        process.env.UPSTASH_REDIS_REST_TOKEN = prevToken;
    }
  });
});
