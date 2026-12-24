/** @jest-environment node */
/**
 * Peak-memory benchmark for the streamed /complete pipeline (issue #1295).
 *
 * The old implementation concatenated the whole file into one Buffer, copied
 * it into a Uint8Array and a File, and kept a second full copy alive while
 * re-downloading from the gateway — roughly 300-400 MB peak RSS for a
 * 100 MB upload. The streamed pipeline must stay far below the 64 MB budget
 * the issue sets: a 100 MB file must never be resident all at once.
 *
 * This seeds a real 100 MB / 100-chunk session into the SQLite chunk store,
 * then measures live-memory growth across `prepareStreamedAssembly()` (the
 * hashing pass) plus draining the multipart body that would be handed to
 * `fetch(..., { duplex: 'half' })`.
 *
 * Run the strict budget check with:
 *   npm run test:memory
 * (`NODE_OPTIONS=--expose-gc` lets the harness force a GC at each sample so
 * it measures the *live* set instead of uncollected garbage. Under a plain
 * `npm test` there is no way to force GC: the reading is then mostly
 * garbage V8 hasn't collected yet (it has swung past 300 MB in CI), so
 * only the streaming-correctness checks run there and the budget is
 * enforced by the memory-regression CI job.)
 */
import { Readable } from 'stream';
import {
  initSession,
  writeChunk,
  prepareStreamedAssembly,
  cleanupSession,
  CHUNK_SIZE_BYTES,
} from '@/lib/chunkedUploadStore';
import { pinFile } from '@/lib/pinning';
import { buildStreamingMultipartBody } from '@/lib/streamingMultipart';

/** 100 chunks x 1 MB = the 100 MB /init cap. */
const TOTAL_CHUNKS = 100;
const FILE_SIZE = TOTAL_CHUNKS * CHUNK_SIZE_BYTES;

/** Budget from the issue: peak memory for a 100 MB complete must be < 64 MB. */
const PEAK_MEMORY_BUDGET_MB = 64;
const hasGc = typeof (globalThis as { gc?: () => void }).gc === 'function';

/** Bytes of live heap + Buffer backing stores, in MB. */
async function liveMb(): Promise<number> {
  if (hasGc) {
    const gc = (globalThis as unknown as { gc: () => void }).gc;
    // Buffer backing stores are released by finalizers that run after the
    // collection that found them dead, so a single gc() can still count
    // already-dropped 1 MB chunks (or seeding garbage) as live. Collect,
    // yield so finalizers run, then collect again for a stable reading.
    gc();
    await new Promise((resolve) => setImmediate(resolve));
    gc();
  }
  const { heapUsed, external } = process.memoryUsage();
  return (heapUsed + external) / (1024 * 1024);
}

describe('issue #1295: 100 MB complete stays under the memory budget', () => {
  it('streams a 100 MB assembly without ever holding the whole file', async () => {
    const { sessionId } = await initSession({
      filename: 'big.mp4',
      fileType: 'video/mp4',
      fileSize: FILE_SIZE,
      totalChunks: TOTAL_CHUNKS,
    });

    // Seed one 1 MB chunk per index; the same source buffer is reused, so
    // seeding itself only ever holds 1 MB.
    const source = Buffer.alloc(CHUNK_SIZE_BYTES, 0x5a);
    for (let i = 0; i < TOTAL_CHUNKS; i++) {
      await writeChunk(sessionId, i, source);
    }

    // Baseline AFTER seeding: this measures /complete's own footprint.
    const baseline = await liveMb();
    let peak = baseline;

    const assembly = await prepareStreamedAssembly(sessionId);
    expect(assembly.totalBytes).toBe(FILE_SIZE);

    const { stream, contentLength } = buildStreamingMultipartBody(
      'bench-boundary',
      assembly.filename,
      assembly.fileType,
      assembly.totalBytes,
      assembly.chunks,
    );

    let received = 0;
    let seen = 0;
    for await (const piece of stream as unknown as AsyncIterable<Uint8Array>) {
      received += piece.length;
      // Sample every ~10 chunks: enough to catch any accumulation without
      // paying for a forced GC per 1 MB piece.
      if (++seen % 10 === 0) peak = Math.max(peak, await liveMb());
    }
    peak = Math.max(peak, await liveMb());

    // Exactly one complete file, nothing lost between framing and chunks.
    expect(received).toBe(contentLength);
    expect(received).toBeGreaterThanOrEqual(FILE_SIZE);

    const growthMb = peak - baseline;
    // eslint-disable-next-line no-console
    console.log(
      `[#1295] 100 MB complete live-memory growth: ${growthMb.toFixed(1)} MB ` +
        `(budget ${PEAK_MEMORY_BUDGET_MB} MB, gc forced: ${hasGc})`,
    );
    if (hasGc) {
      expect(growthMb).toBeLessThan(PEAK_MEMORY_BUDGET_MB);
    }

    await cleanupSession(sessionId);
  }, 120_000);

  it('stays under the budget through the pinning layer, failover included', async () => {
    const { sessionId } = await initSession({
      filename: 'big.mp4',
      fileType: 'video/mp4',
      fileSize: FILE_SIZE,
      totalChunks: TOTAL_CHUNKS,
    });
    const source = Buffer.alloc(CHUNK_SIZE_BYTES, 0x5a);
    for (let i = 0; i < TOTAL_CHUNKS; i++) {
      await writeChunk(sessionId, i, source);
    }

    const originalEnv = process.env;
    const originalFetch = global.fetch;
    process.env = {
      ...originalEnv,
      PINNING_PROVIDERS: 'pinata,kubo',
      PINATA_API_KEY: 'k',
      PINATA_SECRET: 's',
      KUBO_API_URL: 'http://kubo.internal:5001',
    };
    try {
      const baseline = await liveMb();
      let peak = baseline;
      const received: number[] = [];

      /** Reads an upload the way a socket would, sampling memory as it goes. */
      const drain = async (body: AsyncIterable<Uint8Array>) => {
        let bytes = 0;
        let nextSample = 10 * CHUNK_SIZE_BYTES;
        for await (const piece of body) {
          bytes += piece.length;
          if (bytes >= nextSample) {
            nextSample += 10 * CHUNK_SIZE_BYTES;
            peak = Math.max(peak, await liveMb());
          }
        }
        received.push(bytes);
      };

      const assembly = await prepareStreamedAssembly(sessionId);
      global.fetch = (async (url: string, init: RequestInit) => {
        if (url.includes('/cat')) {
          const chunks = assembly.chunks();
          return new Response(
            new ReadableStream({
              pull(controller) {
                const next = chunks.next();
                if (next.done) controller.close();
                else controller.enqueue(new Uint8Array(next.value));
              },
            }),
          );
        }
        await drain(init.body as unknown as AsyncIterable<Uint8Array>);
        return url.includes('pinata')
          ? new Response('', { status: 503 })
          : new Response('{"Hash":"bafyBig","Size":"1"}');
      }) as unknown as typeof fetch;

      const result = await pinFile({
        open: () => Readable.from(assembly.chunks(), { objectMode: false }),
        filename: assembly.filename,
        contentType: assembly.fileType,
        size: assembly.totalBytes,
        sha256: assembly.sha256,
      });
      peak = Math.max(peak, await liveMb());

      expect(result.provider).toBe('kubo');
      // Both providers were sent the whole file.
      expect(received).toHaveLength(2);
      expect(Math.min(...received)).toBeGreaterThan(FILE_SIZE);

      const growthMb = peak - baseline;
      // eslint-disable-next-line no-console
      console.log(
        `[#1818] 100 MB pin with failover live-memory growth: ` +
          `${growthMb.toFixed(1)} MB (budget ${PEAK_MEMORY_BUDGET_MB} MB, gc forced: ${hasGc})`,
      );
      if (hasGc) {
        expect(growthMb).toBeLessThan(PEAK_MEMORY_BUDGET_MB);
      }
    } finally {
      process.env = originalEnv;
      global.fetch = originalFetch;
      await cleanupSession(sessionId);
    }
  }, 120_000);
});
