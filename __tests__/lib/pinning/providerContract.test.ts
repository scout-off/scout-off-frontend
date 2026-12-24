/** @jest-environment node */
/** Every pinning provider must pass this same suite (issue #1818). */
import http from 'http';
import type { AddressInfo } from 'net';
import { Readable } from 'stream';
import { kuboProvider } from '@/lib/pinning/kuboProvider';
import { pinataProvider } from '@/lib/pinning/pinataProvider';
import { PinningError, type PinningProvider } from '@/lib/pinning/types';
import {
  importFile,
  installFakePinningBackends,
  setPinningEnv,
  type BackendName,
  type FakePinningBackends,
} from '@/test-utils/fakePinningBackends';

const ORIGINAL_ENV = process.env;
const originalFetch = global.fetch;
let backends: FakePinningBackends;

/** Spans several 256 KiB blocks, so the CID depends on chunking and links. */
const LARGE = Buffer.alloc(700_000, 'scoutoff');
const SMALL = Buffer.from('hello world');
// base32(0x01 0x55 0x12 0x20 + sha256("hello world")), computed separately.
const SMALL_CID = 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e';

const pin = (provider: PinningProvider, bytes: Buffer, timeoutMs?: number) =>
  provider.pinFile(Readable.from([bytes], { objectMode: false }), {
    filename: 'clip "final".mp4',
    contentType: 'video/mp4',
    size: bytes.length,
    timeoutMs,
  });

async function failureOf(promise: Promise<unknown>): Promise<PinningError> {
  const err = await promise.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(PinningError);
  return err;
}

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
  setPinningEnv();
  backends = installFakePinningBackends();
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
  global.fetch = originalFetch;
});

const PROVIDERS: [BackendName, PinningProvider, string][] = [
  ['pinata', pinataProvider, 'PINATA_API_KEY'],
  ['kubo', kuboProvider, 'KUBO_API_URL'],
];

describe.each(PROVIDERS)('%s provider', (name, provider, requiredVar) => {
  it('is named and reports the variables it is missing', () => {
    expect(provider.name).toBe(name);
    expect(provider.missingEnvVars()).toEqual([]);
    delete process.env[requiredVar];
    expect(provider.missingEnvVars()).toEqual([requiredVar]);
  });

  it.each([
    ['single-block', SMALL],
    ['multi-block', LARGE],
  ])('pins the exact bytes of a %s file', async (_label, bytes) => {
    const { cid, size } = await pin(provider, bytes);
    expect(cid).toBe(importFile(bytes).cid);
    expect(size).toBe(importFile(bytes).dagSize);
    expect(backends.pins[name].get(cid)!.equals(new Uint8Array(bytes))).toBe(
      true,
    );
    expect(backends.lastFilePart[name]).toContain(
      'filename="clip _final_.mp4"',
    );
    expect(backends.lastFilePart[name]).toContain('Content-Type: video/mp4');
  });

  it('returns a CIDv1 with raw leaves', async () => {
    expect((await pin(provider, SMALL)).cid).toBe(SMALL_CID);
  });

  it('pins JSON', async () => {
    const doc = { wallet: 'GABC', nested: { level: 2 }, skipped: undefined };
    const { cid } = await provider.pinJson(doc, { name: 'Profile' });
    expect(backends.pins[name].get(cid)!.toString()).toBe(
      '{"wallet":"GABC","nested":{"level":2}}',
    );
  });

  it('unpins, and rejects when the provider refuses', async () => {
    const { cid } = await pin(provider, SMALL);
    await provider.unpin(cid);
    expect(backends.pins[name].has(cid)).toBe(false);

    backends.fail[name] = 500;
    const err = await failureOf(provider.unpin(cid));
    expect(err.message).toBe(`${provider.label} responded 500: boom`);
  });

  it.each([
    [503, true],
    [429, true],
    [403, true],
    [400, false],
    [413, false],
  ])('classifies HTTP %i as retryable: %s', async (status, retryable) => {
    backends.fail[name] = status;
    const err = await failureOf(pin(provider, SMALL));
    expect(err).toMatchObject({
      provider: name,
      status,
      retryable,
      timedOut: false,
    });
    expect((await failureOf(provider.pinJson({ a: 1 }))).retryable).toBe(
      retryable,
    );
  });

  it('classifies a network failure as retryable', async () => {
    backends.fail[name] = new TypeError('fetch failed');
    expect(await failureOf(pin(provider, SMALL))).toMatchObject({
      retryable: true,
      message: 'fetch failed',
    });
  });

  it('gives up after the timeout', async () => {
    backends.fail[name] = (init) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () =>
          reject(init.signal!.reason),
        );
      });
    expect(await failureOf(pin(provider, SMALL, 20))).toMatchObject({
      retryable: true,
      timedOut: true,
    });
  });

  it('rejects a response without a CID', async () => {
    backends.fail[name] = async () => new Response('{}');
    expect((await failureOf(pin(provider, SMALL))).message).toMatch(
      /response missing/,
    );
  });

  it('reports health', async () => {
    expect(await provider.health()).toBe('ok');
    backends.fail[name] = 401;
    expect(await provider.checkHealth()).toEqual({
      status: 'degraded',
      error: `${provider.label} returned HTTP 401`,
    });
    backends.fail[name] = 503;
    expect(await provider.health()).toBe('down');
    backends.fail[name] = new TypeError('fetch failed');
    expect(await provider.checkHealth()).toEqual({
      status: 'down',
      error: 'fetch failed',
    });
  });

  it('fails without calling out when it is not configured', async () => {
    delete process.env[requiredVar];
    await failureOf(pin(provider, SMALL));
    expect(await provider.health()).toBe('down');
    expect(backends.fetch).not.toHaveBeenCalled();
  });
});

describe('CID stability across providers', () => {
  it.each([
    ['single-block', SMALL],
    ['multi-block', LARGE],
  ])('gives a %s file the same CID everywhere', async (_label, bytes) => {
    const [a, b] = await Promise.all([
      pin(pinataProvider, bytes),
      pin(kuboProvider, bytes),
    ]);
    expect(a).toEqual(b);
  });

  it('gives a JSON document the same CID everywhere', async () => {
    const doc = { b: 1, a: ['é', null], 2: 'x', d: undefined };
    const [a, b] = await Promise.all([
      pinataProvider.pinJson(doc),
      kuboProvider.pinJson(doc),
    ]);
    expect(a).toEqual(b);
  });
});

describe('kubo provider specifics', () => {
  it('sends the bearer token only when one is set', async () => {
    await pin(kuboProvider, SMALL);
    expect(backends.lastHeaders.kubo).toMatchObject({
      Authorization: 'Bearer kubo-token',
    });
    delete process.env.KUBO_API_TOKEN;
    await pin(kuboProvider, SMALL);
    expect(backends.lastHeaders.kubo).not.toHaveProperty('Authorization');
  });

  it('treats an already unpinned CID as done', async () => {
    await expect(kuboProvider.unpin(SMALL_CID)).resolves.toBeUndefined();
  });

  it('streams a file over a real connection', async () => {
    global.fetch = originalFetch;
    let refuse = false;
    const requests: { length: string | undefined; bytes: number }[] = [];
    const server = http.createServer((req, res) => {
      if (refuse) {
        // Answers without reading the body, like an overloaded proxy.
        res.writeHead(503).end('busy');
        return;
      }
      let bytes = 0;
      req.on('data', (chunk: Buffer) => (bytes += chunk.length));
      req.on('end', () => {
        requests.push({ length: req.headers['content-length'], bytes });
        res.end('{"Name":"f","Hash":"bafyReal","Size":"5000100"}\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    process.env.KUBO_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const big = Buffer.alloc(5_000_000, 1);
      expect(await pin(kuboProvider, big)).toEqual({
        cid: 'bafyReal',
        size: 5_000_100,
      });
      expect(requests[0].length).toBe(String(requests[0].bytes));
      expect(requests[0].bytes).toBeGreaterThan(big.length);

      refuse = true;
      expect((await failureOf(pin(kuboProvider, big))).retryable).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
