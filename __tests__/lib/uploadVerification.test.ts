/** @jest-environment node */
import {
  sha256Hex,
  verifyUploadedDigest,
  UploadVerificationError,
} from '@/lib/uploadVerification';

const originalFetch = global.fetch;
const mockFetch = jest.fn();

beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe('sha256Hex', () => {
  it('produces a deterministic hash for the same bytes', () => {
    const bytes = Buffer.from('hello world');
    expect(sha256Hex(bytes)).toBe(sha256Hex(Buffer.from('hello world')));
  });

  it('produces different hashes for different bytes', () => {
    expect(sha256Hex(Buffer.from('a'))).not.toBe(sha256Hex(Buffer.from('b')));
  });
});

describe('verifyUploadedDigest (issue #699)', () => {
  const digest = sha256Hex(Buffer.from('the uploaded file'));

  it('resolves when the gateway serves byte-identical content', async () => {
    mockFetch.mockResolvedValueOnce(new Response('the uploaded file'));

    await expect(
      verifyUploadedDigest('QmSomeCid', digest),
    ).resolves.toBeUndefined();
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/ipfs\/QmSomeCid$/);
  });

  it('throws UploadVerificationError when the gateway content does not match', async () => {
    mockFetch.mockResolvedValueOnce(new Response('a different file'));

    await expect(verifyUploadedDigest('QmSomeCid', digest)).rejects.toThrow(
      UploadVerificationError,
    );
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new Error('network error'))],
    [
      'answers with an error',
      () => Promise.resolve(new Response('', { status: 504 })),
    ],
  ])('throws a retryable error when the gateway %s', async (_label, answer) => {
    mockFetch.mockImplementationOnce(answer);

    await expect(verifyUploadedDigest('QmSomeCid', digest)).rejects.toThrow(
      /could not verify the upload/i,
    );
  });

  it('gives up when the gateway stops sending partway', async () => {
    jest.useFakeTimers();
    try {
      mockFetch.mockImplementationOnce(
        async (_url: string, init: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array([1]));
                init.signal!.addEventListener('abort', () =>
                  controller.error(init.signal!.reason),
                );
              },
            }),
          ),
      );
      const result = expect(
        verifyUploadedDigest('QmSomeCid', digest),
      ).rejects.toThrow(/could not verify the upload/i);
      await jest.advanceTimersByTimeAsync(16_000);
      await result;
    } finally {
      jest.useRealTimers();
    }
  });
});
