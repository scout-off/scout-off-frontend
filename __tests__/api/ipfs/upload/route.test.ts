/** @jest-environment node */
import { NextRequest } from 'next/server';
import {
  installFakePinningBackends,
  setPinningEnv,
  type FakePinningBackends,
} from '@/test-utils/fakePinningBackends';
import { UploadTrackingStore } from '@/lib/uploadTrackingStore';

// The route now delegates rate limiting to the shared lib/rateLimit.ts
// (issue #658 — see lib/rateLimit.ts and __tests__/lib/rateLimit.test.ts
// for the Redis-backed/in-memory-fallback behavior itself). Here we only
// need *a* working per-key/window counter so this route's existing
// "11th request in the window gets rate limited" test still exercises real
// rate-limiting behavior, without re-testing lib/rateLimit's store
// selection logic. getClientIp is left as the real implementation since
// it's a small pure function this suite already exercises directly.
jest.mock('@/lib/rateLimit', () => {
  const actual = jest.requireActual('@/lib/rateLimit');
  const state = new Map<string, { count: number; firstSeen: number }>();
  return {
    ...actual,
    checkRateLimit: jest.fn(
      async (key: string, opts: { limit: number; windowMs: number }) => {
        const now = Date.now();
        const entry = state.get(key);
        if (!entry || now - entry.firstSeen > opts.windowMs) {
          state.set(key, { count: 1, firstSeen: now });
          return { limited: false };
        }
        entry.count += 1;
        if (entry.count > opts.limit) {
          return {
            limited: true,
            retryAfterSec: Math.ceil(
              (opts.windowMs - (now - entry.firstSeen)) / 1000,
            ),
          };
        }
        return { limited: false };
      },
    ),
  };
});

import { POST } from '../../../../app/api/ipfs/upload/route';

const JPEG_HEADER = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const INVALID_HEADER = new Uint8Array(12); // all zero bytes — no known signature

function makeFile(
  bytes: Uint8Array,
  name = 'photo.jpg',
  type = 'image/jpeg',
): File {
  return new File([bytes.buffer as ArrayBuffer], name, { type });
}

function makeRequest(
  options: { form?: FormData; ip?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (options.ip) headers['x-forwarded-for'] = options.ip;

  return new NextRequest('http://localhost:3000/api/ipfs/upload', {
    method: 'POST',
    headers,
    body: options.form,
  });
}

describe('POST /api/ipfs/upload', () => {
  const ORIGINAL_ENV = process.env;
  const originalFetch = global.fetch;
  let backends: FakePinningBackends;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    setPinningEnv();
    backends = installFakePinningBackends();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = originalFetch;
    UploadTrackingStore.resetInstance();
    jest.restoreAllMocks();
  });

  it('returns 503 before doing any work when Pinata credentials are missing', async () => {
    delete process.env.PINATA_SECRET;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const form = new FormData();
    form.append('caption', 'hello');
    const res = await POST(makeRequest({ form, ip: 'ip-upload-nocreds' }));
    expect(backends.fetch).not.toHaveBeenCalled();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'IPFS uploads are not configured',
    });
  });

  it('returns 400 when the request body is not valid form data', async () => {
    const req = new NextRequest('http://localhost:3000/api/ipfs/upload', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': 'ip-badform',
      },
      body: JSON.stringify({ foo: 'bar' }),
    });

    const res = await POST(req);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid form data' });
  });

  it('returns 400 when no file is provided', async () => {
    const form = new FormData();
    form.append('caption', 'hello');
    const req = makeRequest({ form, ip: 'ip-nofile' });

    const res = await POST(req);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'No file provided' });
  });

  it('returns 400 when the file exceeds the 100 MB size limit', async () => {
    const oversized = new Uint8Array(101 * 1024 * 1024);
    oversized.set(JPEG_HEADER, 0);
    const bigFile = makeFile(oversized, 'huge.jpg', 'image/jpeg');

    const form = new FormData();
    form.append('file', bigFile);
    const req = makeRequest({ form, ip: 'ip-oversize' });

    const res = await POST(req);

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/exceeds the 100 MB size limit/);
  });

  it('returns 400 for a disallowed MIME type', async () => {
    const file = makeFile(JPEG_HEADER, 'doc.pdf', 'application/pdf');
    const form = new FormData();
    form.append('file', file);
    const req = makeRequest({ form, ip: 'ip-badmime' });

    const res = await POST(req);

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/is not allowed/);
  });

  it('returns 400 when the file content does not match its declared MIME type', async () => {
    const file = makeFile(INVALID_HEADER, 'fake.jpg', 'image/jpeg');
    const form = new FormData();
    form.append('file', file);
    const req = makeRequest({ form, ip: 'ip-spoof' });

    const res = await POST(req);

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/does not match its declared type/);
  });

  it('uploads a valid image to Pinata and returns the CID', async () => {
    const form = new FormData();
    form.append('file', makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg'));

    const res = await POST(makeRequest({ form, ip: 'ip-success' }));

    expect(res.status).toBe(200);
    const { cid } = await res.json();
    expect(backends.pins.pinata.get(cid)!.toString('hex')).toBe(
      Buffer.from([...JPEG_HEADER]).toString('hex'),
    );
    expect(backends.calls[0]).toBe('pinata POST /pinning/pinFileToIPFS');
    expect(backends.lastHeaders.pinata).toMatchObject({
      pinata_api_key: 'test-api-key',
      pinata_secret_api_key: 'test-secret',
    });
    expect(backends.lastFilePart.pinata).toContain('Content-Type: image/jpeg');
  });

  it('falls over to the next provider when Pinata is down', async () => {
    process.env.PINNING_PROVIDERS = 'pinata,kubo';
    backends.fail.pinata = 503;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const form = new FormData();
    form.append('file', makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg'));

    const res = await POST(makeRequest({ form, ip: 'ip-failover' }));

    expect(res.status).toBe(200);
    const { cid } = await res.json();
    expect(backends.pins.kubo.has(cid)).toBe(true);
    expect(UploadTrackingStore.getInstance().getPinProviders(cid)).toEqual([
      'kubo',
    ]);
  });

  it('returns 504 when the provider times out', async () => {
    backends.fail.pinata = new DOMException('Timed out', 'TimeoutError');
    const form = new FormData();
    form.append('file', makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg'));

    const res = await POST(makeRequest({ form, ip: 'ip-timeout' }));

    expect(res.status).toBe(504);
  });

  it('returns 502 when the Pinata upload fails', async () => {
    backends.fail.pinata = new Error('pinata unreachable');

    const file = makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg');
    const form = new FormData();
    form.append('file', file);
    const req = makeRequest({ form, ip: 'ip-pinata-error' });

    const res = await POST(req);

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: 'Failed to upload file to IPFS',
    });
  });

  it('sanitizes text fields present alongside the file', async () => {
    const file = makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg');
    const form = new FormData();
    form.append('caption', '<script>alert(1)</script>hello');
    form.append('file', file);
    const req = makeRequest({ form, ip: 'ip-sanitize' });

    const res = await POST(req);

    expect(res.status).toBe(200);
  });

  describe('post-upload integrity verification (issue #699)', () => {
    it('returns 502 when the gateway serves content that does not match what was uploaded', async () => {
      backends.corruptReads = true;

      const file = makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg');
      const form = new FormData();
      form.append('file', file);
      const req = makeRequest({ form, ip: 'ip-verify-mismatch' });

      const res = await POST(req);

      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toMatch(/failed integrity verification/i);
    });

    it('returns 502 with a retryable error when the gateway cannot be reached for verification', async () => {
      const pin = backends.fetch.getMockImplementation()!;
      backends.fetch.mockImplementation(async (url: string, init) => {
        if (url.includes('/ipfs/')) throw new Error('gateway timeout');
        return pin(url, init);
      });

      const file = makeFile(JPEG_HEADER, 'photo.jpg', 'image/jpeg');
      const form = new FormData();
      form.append('file', file);
      const req = makeRequest({ form, ip: 'ip-verify-unreachable' });

      const res = await POST(req);

      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toMatch(/could not verify the upload/i);
    });
  });

  it('rate limits after exceeding 10 requests from the same IP within the window', async () => {
    const ip = 'ip-rate-limited';

    let lastRes;
    for (let i = 0; i < 11; i++) {
      const form = new FormData();
      // Deliberately omit the file so requests resolve quickly with a 400,
      // except we only care about the 11th response's rate-limit status.
      lastRes = await POST(makeRequest({ form, ip }));
    }

    expect(lastRes!.status).toBe(429);
    const body = await lastRes!.json();
    expect(body).toEqual({ error: 'Too many requests' });
    expect(lastRes!.headers.get('Retry-After')).toBeTruthy();
  });

  it('falls back to the x-real-ip header when x-forwarded-for is absent', async () => {
    const form = new FormData();
    form.append('caption', 'hi');
    const req = new NextRequest('http://localhost:3000/api/ipfs/upload', {
      method: 'POST',
      headers: { 'x-real-ip': '203.0.113.5' },
      body: form,
    });

    const res = await POST(req);

    // No file provided — still exercises the getClientIp x-real-ip branch.
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'No file provided' });
  });
});
