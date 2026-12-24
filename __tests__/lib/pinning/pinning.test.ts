/** @jest-environment node */
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import {
  describePinningConfigProblems,
  getMonitoredProviderNames,
  getPinningOrder,
  isPinningConfigured,
  pinFile,
  PinningError,
  pinJsonDocument,
  unpinCid,
} from '@/lib/pinning';
import { sha256Hex, UploadVerificationError } from '@/lib/uploadVerification';
import { UploadTrackingStore } from '@/lib/uploadTrackingStore';
import {
  installFakePinningBackends,
  setPinningEnv,
  type FakePinningBackends,
} from '@/test-utils/fakePinningBackends';

const ORIGINAL_ENV = process.env;
const originalFetch = global.fetch;
const FILE = Buffer.alloc(600_000, 'highlight');
let backends: FakePinningBackends;

function fileSource(bytes = FILE) {
  const streams: Readable[] = [];
  return {
    streams,
    open: () => {
      const stream = Readable.from([bytes], { objectMode: false });
      streams.push(stream);
      return stream;
    },
    filename: 'clip.mp4',
    contentType: 'video/mp4',
    size: bytes.length,
    sha256: sha256Hex(bytes),
  };
}

const holders = (cid: string) =>
  UploadTrackingStore.getInstance().getPinProviders(cid);

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
  setPinningEnv('pinata,kubo');
  UploadTrackingStore.resetInstance();
  backends = installFakePinningBackends();
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
  global.fetch = originalFetch;
  UploadTrackingStore.resetInstance();
});

describe('PINNING_PROVIDERS', () => {
  it('defaults to Pinata only, even when Kubo is configured', async () => {
    delete process.env.PINNING_PROVIDERS;
    expect(getPinningOrder()).toEqual(['pinata']);
    backends.fail.pinata = 503;
    await expect(pinFile(fileSource())).rejects.toThrow(PinningError);
    expect(backends.calls.some((c) => c.startsWith('kubo'))).toBe(false);
  });

  it('ignores case, spaces, blanks and duplicates', () => {
    process.env.PINNING_PROVIDERS = ' Kubo, pinata,,KUBO ';
    expect(getPinningOrder()).toEqual(['kubo', 'pinata']);
  });

  it('decides which provider is used first', async () => {
    process.env.PINNING_PROVIDERS = 'kubo,pinata';
    expect((await pinFile(fileSource())).provider).toBe('kubo');
    expect(backends.pins.pinata.size).toBe(0);
  });

  it('skips listed providers that are not configured', async () => {
    delete process.env.PINATA_SECRET;
    expect(isPinningConfigured()).toBe(true);
    expect((await pinFile(fileSource())).provider).toBe('kubo');
  });

  it('reports unusable configuration', async () => {
    process.env.PINNING_PROVIDERS = 'pinatta,kubo';
    delete process.env.KUBO_API_URL;
    expect(isPinningConfigured()).toBe(false);
    expect(describePinningConfigProblems()).toBe(
      'pinatta: unknown provider; kubo: missing KUBO_API_URL',
    );
    await expect(pinFile(fileSource())).rejects.toThrow(
      'IPFS uploads are not configured',
    );
  });

  it('keeps monitoring a configured provider that left the order', () => {
    process.env.PINNING_PROVIDERS = 'kubo';
    expect(getMonitoredProviderNames()).toEqual(['kubo', 'pinata']);
  });
});

describe('failover', () => {
  it('uses the next provider when the first answers 503, and records it', async () => {
    const primary = await pinFile(fileSource());
    UploadTrackingStore.resetInstance();
    backends.fail.pinata = 503;
    const log = { warn: jest.fn(), error: jest.fn() };
    const source = fileSource();

    const result = await pinFile(source, log);

    expect(result.provider).toBe('kubo');
    // The CID stored on chain does not depend on who pinned it.
    expect(result.cid).toBe(primary.cid);
    expect(backends.pins.kubo.has(result.cid)).toBe(true);
    expect(holders(result.cid)).toContain('kubo');
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('trying the next one'),
      expect.objectContaining({ provider: 'pinata', next: 'kubo' }),
    );
    expect(source.streams).toHaveLength(2);
    expect(source.streams.every((s) => s.destroyed)).toBe(true);
  });

  it('records only the provider that took the pin', async () => {
    backends.fail.pinata = 503;
    const { cid } = await pinFile(fileSource());
    expect(holders(cid)).toEqual(['kubo']);
  });

  it('starts the file again when the first provider fails midway', async () => {
    backends.fail.pinata = async (init) => {
      for await (const _ of init.body as unknown as AsyncIterable<unknown>) {
        break;
      }
      throw new TypeError('socket hang up');
    };
    const { cid, provider } = await pinFile(fileSource());
    expect(provider).toBe('kubo');
    expect(backends.pins.kubo.get(cid)!.equals(new Uint8Array(FILE))).toBe(
      true,
    );
  });

  it('does not resend content the first provider rejected', async () => {
    backends.fail.pinata = 400;
    await expect(pinFile(fileSource())).rejects.toMatchObject({
      provider: 'pinata',
      status: 400,
    });
    expect(backends.calls).toHaveLength(1);
  });

  it('throws the last error when every provider fails', async () => {
    backends.fail = { pinata: 503, kubo: 500 };
    await expect(pinFile(fileSource())).rejects.toMatchObject({
      provider: 'kubo',
      status: 500,
    });
  });

  it('leaves time for the next provider when the first one hangs', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      backends.fail.pinata = (init) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () =>
            reject(init.signal!.reason),
          );
        });
      const pending = pinFile(fileSource());
      await jest.advanceTimersByTimeAsync(20_000);
      expect((await pending).provider).toBe('kubo');
    } finally {
      jest.useRealTimers();
    }
  });

  it('covers JSON documents too', async () => {
    backends.fail.pinata = 503;
    const { cid, provider } = await pinJsonDocument({ name: 'Alice' });
    expect(provider).toBe('kubo');
    expect(holders(cid)).toEqual(['kubo']);
  });
});

describe('verification', () => {
  it.each(['pinata,kubo', 'kubo,pinata'])(
    'rejects content served back altered (%s)',
    async (order) => {
      process.env.PINNING_PROVIDERS = order;
      backends.corruptReads = true;
      await expect(pinFile(fileSource())).rejects.toThrow(
        UploadVerificationError,
      );
    },
  );

  it('reads a Kubo pin back from the node, not the public gateway', async () => {
    process.env.PINNING_PROVIDERS = 'kubo';
    await pinFile(fileSource());
    expect(backends.calls).toEqual([
      'kubo POST /api/v0/add',
      'kubo POST /api/v0/cat',
    ]);
  });

  it('keeps the pin location when verification fails, so it can be cleaned up', async () => {
    backends.corruptReads = true;
    await expect(pinFile(fileSource())).rejects.toThrow();
    const [cid] = [...backends.pins.pinata.keys()];
    expect(holders(cid)).toEqual(['pinata']);
  });
});

describe('unpinCid', () => {
  it('unpins from the provider that holds the CID', async () => {
    backends.fail.pinata = 503;
    const { cid } = await pinFile(fileSource());
    backends.fail = {};
    // Still reachable for cleanup after being removed from the order.
    process.env.PINNING_PROVIDERS = 'pinata';
    backends.calls.length = 0;

    expect(await unpinCid(cid)).toEqual({ ok: true });
    expect(backends.calls).toEqual(['kubo POST /api/v0/pin/rm']);
    expect(holders(cid)).toEqual([]);
  });

  it('unpins from every provider that holds the CID', async () => {
    const { cid } = await pinFile(fileSource());
    process.env.PINNING_PROVIDERS = 'kubo';
    await pinFile(fileSource());
    expect(holders(cid).sort()).toEqual(['kubo', 'pinata']);

    expect(await unpinCid(cid)).toEqual({ ok: true });
    expect(backends.pins.pinata.size + backends.pins.kubo.size).toBe(0);
  });

  it('remembers a holder that could not be reached', async () => {
    const { cid } = await pinFile(fileSource());
    process.env.PINNING_PROVIDERS = 'kubo';
    await pinFile(fileSource());
    backends.fail.pinata = 503;

    expect(await unpinCid(cid)).toEqual({
      ok: false,
      error: 'Pinata responded 503: boom',
    });
    expect(holders(cid)).toEqual(['pinata']);
  });

  it('assumes Pinata for pins made before tracking existed', async () => {
    process.env.PINNING_PROVIDERS = 'kubo';
    expect(await unpinCid('QmLegacy')).toEqual({ ok: true });
    expect(backends.calls).toEqual(['pinata DELETE /pinning/unpin/QmLegacy']);
  });

  it('reports a recorded provider this build does not know', async () => {
    UploadTrackingStore.getInstance().recordPinLocation('bafyX', 'gone');
    expect(await unpinCid('bafyX')).toEqual({
      ok: false,
      error: 'Unknown pinning provider "gone"',
    });
  });
});

describe('call sites', () => {
  const ROOT = path.resolve(__dirname, '../../..');

  function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return /\.(ts|tsx|js|jsx)$/.test(entry.name) ? [full] : [];
    });
  }

  it('only the provider adapters talk to a pinning API', () => {
    const offenders = ['app', 'components', 'context', 'hooks', 'lib']
      .flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
      .filter((file) => !/lib\/pinning\/\w+Provider\.ts$/.test(file))
      .filter((file) =>
        /api\.pinata\.cloud|\/api\/v0\/|getPinataCredentials\(/.test(
          fs.readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => path.relative(ROOT, file));
    // Defines the credentials helper the Pinata adapter uses.
    expect(offenders).toEqual(['lib/pinataConfig.ts']);
  });
});
