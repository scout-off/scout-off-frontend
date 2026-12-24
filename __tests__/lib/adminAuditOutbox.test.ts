import {
  __resetOutboxForTests,
  backoffDelay,
  drainOutbox,
  readOutbox,
  runAuditedAdminAction,
  subscribeOutbox,
} from '@/lib/adminAuditOutbox';
import { fetchWithTimeout } from '@/lib/fetchWithRetry';

jest.mock('@/lib/fetchWithRetry', () => ({ fetchWithTimeout: jest.fn() }));
const mockFetch = fetchWithTimeout as jest.Mock;
const ok = () => Promise.resolve({ ok: true, status: 200 });
const fail = () => Promise.resolve({ ok: false, status: 503 });

beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
  __resetOutboxForTests();
});
afterEach(() => jest.useRealTimers());

const bodyOf = (call: unknown[]) =>
  JSON.parse((call[1] as RequestInit).body as string);

describe('admin audit outbox (#1813)', () => {
  it('records pending before signing, then confirms with the tx hash', async () => {
    mockFetch.mockImplementation(ok);
    const sign = jest.fn(async () => {
      expect(mockFetch).toHaveBeenCalledTimes(1);
      return 'TXHASH';
    });
    await expect(
      runAuditedAdminAction({ actionType: 'pause' }, sign),
    ).resolves.toBe('TXHASH');
    const [post, patch] = mockFetch.mock.calls;
    expect((post[1] as RequestInit).method).toBe('POST');
    expect(bodyOf(post)).toMatchObject({
      actionType: 'pause',
      status: 'pending',
    });
    expect((patch[1] as RequestInit).method).toBe('PATCH');
    expect(bodyOf(patch)).toMatchObject({
      idempotencyKey: bodyOf(post).idempotencyKey,
      status: 'submitted',
      txHash: 'TXHASH',
    });
  });

  it('does not start the on-chain action if the pending write fails', async () => {
    mockFetch.mockImplementation(fail);
    const sign = jest.fn();
    await expect(
      runAuditedAdminAction({ actionType: 'pause' }, sign),
    ).rejects.toThrow();
    expect(sign).not.toHaveBeenCalled();
  });

  it('queues a failed confirm, surfaces it, and retries until it succeeds', async () => {
    mockFetch.mockImplementationOnce(ok).mockImplementationOnce(fail);
    const seen: number[] = [];
    subscribeOutbox((n) => seen.push(n));
    await runAuditedAdminAction(
      { actionType: 'validator_add', target: 'GV' },
      async () => 'H',
    );
    expect(readOutbox()).toHaveLength(1);
    expect(seen).toContain(1);

    mockFetch.mockImplementation(fail);
    expect(await drainOutbox(Date.now() + backoffDelay(0))).toBe(1);
    expect(readOutbox()[0].attempts).toBe(2);

    mockFetch.mockImplementation(ok);
    expect(await drainOutbox(Date.now() + 10 * 60_000)).toBe(0);
    expect(seen[seen.length - 1]).toBe(0);
    // Every retry reuses the same idempotency key.
    const keys = new Set(
      mockFetch.mock.calls.slice(1).map((c) => bodyOf(c).idempotencyKey),
    );
    expect(keys.size).toBe(1);
  });

  it('marks the entry failed when signing throws, and rethrows', async () => {
    mockFetch.mockImplementation(ok);
    await expect(
      runAuditedAdminAction({ actionType: 'unpause' }, async () => {
        throw new Error('user rejected');
      }),
    ).rejects.toThrow('user rejected');
    expect(bodyOf(mockFetch.mock.calls[1])).toMatchObject({
      status: 'failed',
      data: { error: 'user rejected' },
    });
  });

  it('backoff is exponential and capped', () => {
    expect(backoffDelay(0)).toBe(2000);
    expect(backoffDelay(1)).toBe(4000);
    expect(backoffDelay(20)).toBe(60_000);
  });
});
