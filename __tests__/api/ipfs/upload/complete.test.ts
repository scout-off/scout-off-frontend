/** @jest-environment node */
import { POST } from '@/app/api/ipfs/upload/complete/route';
import { NextRequest } from 'next/server';
import {
  initSession,
  writeChunk,
  getSessionStatus,
  prepareStreamedAssembly,
  __resetForTests,
} from '@/lib/chunkedUploadStore';
import { sha256Hex } from '@/lib/uploadVerification';
import { UploadTrackingStore } from '@/lib/uploadTrackingStore';
import {
  installFakePinningBackends,
  setPinningEnv,
  type FakePinningBackends,
} from '@/test-utils/fakePinningBackends';

const JPEG_HEADER = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const INVALID_HEADER = new Uint8Array(12);

function makeRequest(body: unknown, ip = 'ip-complete-default'): NextRequest {
  return new NextRequest('http://localhost:3000/api/ipfs/upload/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

async function seedSession(header: Uint8Array, ip: string) {
  const { sessionId } = await initSession({
    filename: 'photo.jpg',
    fileType: 'image/jpeg',
    fileSize: header.length,
    totalChunks: 1,
  });
  await writeChunk(sessionId, 0, Buffer.from([...header]));
  return sessionId;
}

describe('POST /api/ipfs/upload/complete', () => {
  const ORIGINAL_ENV = process.env;
  const originalFetch = global.fetch;
  let backends: FakePinningBackends;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    setPinningEnv();
    backends = installFakePinningBackends();
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    global.fetch = originalFetch;
    UploadTrackingStore.resetInstance();
    jest.restoreAllMocks();
    __resetForTests();
  });

  it('returns 503 before doing any work when Pinata credentials are missing', async () => {
    delete process.env.PINATA_SECRET;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const sessionId = await seedSession(JPEG_HEADER, 'ip-complete-nocreds');
    const res = await POST(makeRequest({ sessionId }, 'ip-complete-nocreds'));
    expect(backends.fetch).not.toHaveBeenCalled();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'IPFS uploads are not configured',
    });
  });

  it('returns 400 for invalid JSON', async () => {
    const req = new NextRequest(
      'http://localhost:3000/api/ipfs/upload/complete',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': 'ip-badjson',
        },
        body: 'not json',
      },
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('returns 400 when sessionId is missing', async () => {
    const res = await POST(makeRequest({}, 'ip-nosession'));
    expect(res.status).toBe(400);
  });

  it('returns 404 for an unknown session', async () => {
    const res = await POST(makeRequest({ sessionId: 'nope' }, 'ip-unknown'));
    expect(res.status).toBe(404);
  });

  it('returns 400 for an incomplete upload (missing chunks)', async () => {
    const { sessionId } = await initSession({
      filename: 'clip.mp4',
      fileType: 'video/mp4',
      fileSize: 20,
      totalChunks: 2,
    });
    // 10 bytes against a 20-byte declared size: total check passes (10 ≤ 20)
    // so the session stays incomplete rather than rejected.
    await writeChunk(sessionId, 0, Buffer.from(new Uint8Array(10)));

    const res = await POST(makeRequest({ sessionId }, 'ip-incomplete'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('UPLOAD_INCOMPLETE');
    expect(body.error.message).toMatch(/incomplete/i);
  });

  it('returns 400 when the assembled file content does not match its declared MIME type', async () => {
    const sessionId = await seedSession(INVALID_HEADER, 'ip-badsignature');
    const res = await POST(makeRequest({ sessionId }, 'ip-badsignature'));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/does not match/i);
    // Session should be cleaned up on rejection.
    expect(await getSessionStatus(sessionId)).toBeNull();
  });

  it('streams the file to Pinata as exactly one complete file', async () => {
    const sessionId = await seedSession(JPEG_HEADER, 'ip-success');

    const res = await POST(makeRequest({ sessionId }, 'ip-success'));

    expect(res.status).toBe(200);
    const { cid } = await res.json();
    // Pinata received exactly the assembled file bytes — one file, whole.
    expect(backends.pins.pinata.size).toBe(1);
    expect(backends.pins.pinata.get(cid)!.toString('hex')).toBe(
      Buffer.from([...JPEG_HEADER]).toString('hex'),
    );
    // Successful completion cleans up the session.
    expect(await getSessionStatus(sessionId)).toBeNull();
  });

  it('returns 502 and preserves the session when the Pinata upload fails, so a retry can skip re-uploading chunks', async () => {
    const sessionId = await seedSession(JPEG_HEADER, 'ip-pinatafail');
    backends.fail.pinata = 503;

    const res = await POST(makeRequest({ sessionId }, 'ip-pinatafail'));

    expect(res.status).toBe(502);
    expect(await getSessionStatus(sessionId)).not.toBeNull();
  });

  it('re-reads the chunks for the next provider when the first one fails', async () => {
    process.env.PINNING_PROVIDERS = 'pinata,kubo';
    backends.fail.pinata = 503;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const sessionId = await seedSession(JPEG_HEADER, 'ip-failover');

    const res = await POST(makeRequest({ sessionId }, 'ip-failover'));

    expect(res.status).toBe(200);
    const { cid } = await res.json();
    expect(backends.pins.kubo.get(cid)!.toString('hex')).toBe(
      Buffer.from([...JPEG_HEADER]).toString('hex'),
    );
    expect(UploadTrackingStore.getInstance().getPinProviders(cid)).toEqual([
      'kubo',
    ]);
  });

  it('prepareStreamedAssembly computes the sha256 without concatenation', async () => {
    const sessionId = await seedSession(JPEG_HEADER, 'ip-digest');
    const assembly = await prepareStreamedAssembly(sessionId);
    expect(assembly.totalBytes).toBe(JPEG_HEADER.length);
    expect(assembly.sha256).toBe(sha256Hex(Buffer.from([...JPEG_HEADER])));
    expect(
      Buffer.concat(
        [...assembly.chunks()].map((c) => new Uint8Array(c)),
      ).toString('hex'),
    ).toBe(Buffer.from([...JPEG_HEADER]).toString('hex'));
  });

  describe('post-upload integrity verification (issue #699)', () => {
    it('returns 502 and preserves the session when the gateway serves mismatched content', async () => {
      const sessionId = await seedSession(JPEG_HEADER, 'ip-verify-mismatch');
      backends.corruptReads = true;

      const res = await POST(makeRequest({ sessionId }, 'ip-verify-mismatch'));

      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toMatch(/failed integrity verification/i);
      expect(await getSessionStatus(sessionId)).not.toBeNull();
    });

    it('returns 502 with a retryable error when the gateway cannot be reached for verification', async () => {
      const sessionId = await seedSession(JPEG_HEADER, 'ip-verify-unreachable');
      const pin = backends.fetch.getMockImplementation()!;
      backends.fetch.mockImplementation(async (url: string, init) => {
        if (url.includes('/ipfs/')) throw new Error('gateway timeout');
        return pin(url, init);
      });

      const res = await POST(
        makeRequest({ sessionId }, 'ip-verify-unreachable'),
      );

      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toMatch(/could not verify the upload/i);
      expect(await getSessionStatus(sessionId)).not.toBeNull();
    });
  });
});
