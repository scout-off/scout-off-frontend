import axios from 'axios';
import { IPFS_FALLBACK_GATEWAYS } from './ipfsGateways';
import { parseRetryAfter } from './retryAfter';

const PRIMARY_GATEWAY =
  process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? 'https://gateway.pinata.cloud/ipfs';

/**
 * Default ordered list of fallback IPFS gateways used when the primary gateway
 * returns a 4xx or 5xx response or times out.
 *
 * Exported so consumers and test suites can reference or override the list.
 */
export const DEFAULT_IPFS_FALLBACKS: string[] = [...IPFS_FALLBACK_GATEWAYS];

/**
 * Per-gateway race timeout. Each concurrent probe is aborted after this many
 * milliseconds if it hasn't responded yet.
 *
 * 3 s is intentionally tighter than the sequential ATTEMPT_TIMEOUT_MS: in a
 * concurrent race we can afford to cut slow gateways loose early because a
 * working peer can win before this timeout fires. The constraint from the
 * issue is first playable frame within 3 s on a healthy primary gateway, so
 * the race probe must complete well within that budget.
 */
export const RACE_TIMEOUT_MS = 3_000;

export interface RacedGatewayResult {
  /** Fully-qualified URL for the CID on the winning gateway. */
  url: string;
  /** The winning gateway base URL. */
  gateway: string;
  /** Round-trip time in milliseconds from race start to first successful HEAD response. */
  latencyMs: number;
  /** True when the primary gateway won the race; false when a fallback gateway won. */
  isPrimary: boolean;
}

/**
 * Race all gateways concurrently for a CID and return the first to respond
 * with a successful HEAD request.
 *
 * Unlike the sequential {@link ipfsUrl}, this fires all probes at once and
 * cancels the losers as soon as the first winner responds. The latency budget
 * is therefore bounded by the *fastest* available gateway rather than the
 * sum of all failures.
 *
 * @param cid       - The IPFS content identifier to resolve.
 * @param fallbacks - Optional ordered list of fallback gateway base URLs.
 *                    Defaults to {@link DEFAULT_IPFS_FALLBACKS}.
 * @param timeoutMs - Per-gateway HEAD-probe timeout in ms. Defaults to
 *                    {@link RACE_TIMEOUT_MS}.
 * @returns The URL and metadata for the fastest-responding gateway.
 * @throws When no gateway responds successfully within the timeout.
 */
export async function raceGateways(
  cid: string,
  fallbacks: string[] = DEFAULT_IPFS_FALLBACKS,
  timeoutMs: number = RACE_TIMEOUT_MS,
): Promise<RacedGatewayResult> {
  const gateways = [PRIMARY_GATEWAY, ...fallbacks];
  const raceStart = performance.now();

  // One AbortController per probe so we can cancel all losers once a winner
  // is found. We deliberately do not share one controller: cancelling a
  // shared signal would race with the winner's own teardown path.
  const controllers = gateways.map(() => new AbortController());

  const probes = gateways.map((gateway, idx): Promise<RacedGatewayResult> => {
    const url = `${gateway}/${cid}`;
    const controller = controllers[idx];

    return new Promise<RacedGatewayResult>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error(`Gateway ${gateway} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      fetch(url, { method: 'HEAD', signal: controller.signal })
        .then((res) => {
          clearTimeout(timeoutId);
          if (!res.ok) {
            reject(new Error(`Gateway ${gateway} returned HTTP ${res.status}`));
            return;
          }
          resolve({
            url,
            gateway,
            latencyMs: Math.round(performance.now() - raceStart),
            isPrimary: idx === 0,
          });
        })
        .catch((err) => {
          clearTimeout(timeoutId);
          reject(err);
        });
    });
  });

  try {
    // Promise.any resolves with the first fulfilled probe and ignores all
    // rejections unless every probe rejects (AggregateError path below).
    const winner = await Promise.any(probes);

    // Cancel all losing probes to free their connections.
    controllers.forEach((ctrl, idx) => {
      if (gateways[idx] !== winner.gateway) {
        ctrl.abort();
      }
    });

    if (!winner.isPrimary) {
      console.warn(
        `[ipfs] Fallback gateway won race (${winner.latencyMs}ms): ${winner.gateway}`,
      );
    }

    return winner;
  } catch (err) {
    // AggregateError: every probe failed.
    throw new Error(
      `[ipfs] All gateways failed race for CID "${cid}". Tried: ${gateways.join(', ')}`,
    );
  }
}

/**
 * Upload a file to IPFS via the internal API route in a single request.
 * Prefer {@link uploadToIPFSChunked} for large files (e.g. highlight-reel
 * videos) on unreliable connections — a dropped connection here means
 * starting over from byte zero.
 *
 * @param file - The file to upload.
 * @returns The IPFS CID string assigned by the pinning service.
 */
export async function uploadToIPFS(file: File): Promise<string> {
  const form = new FormData();
  form.append('file', file);

  const { data } = await axios.post('/api/ipfs/upload', form);
  return data.cid as string;
}

// ── Chunked / resumable upload ──────────────────────────────────────────────
//
// Splits a file into fixed-size chunks and uploads them one at a time
// against app/api/ipfs/upload/{init,chunk,complete} — tuned for the
// low-bandwidth, high-latency mobile connections this product targets
// (issue #664). Each chunk is retried independently with exponential
// backoff before the whole upload gives up, and a failure after exhausting
// retries throws a {@link ChunkedUploadError} carrying enough state
// (`sessionId`, `uploadedChunks`) for a caller to resume from the last
// successfully received chunk rather than restarting the whole file.

/** 1 MB — small enough to complete (or fail) quickly on a weak connection. */
export const CHUNK_SIZE_BYTES = 1 * 1024 * 1024;

/** Per-chunk retry attempts before the upload surfaces as resumable-but-failed. */
const MAX_CHUNK_RETRIES = 4;

/** Base delay for exponential backoff between chunk retries. */
const RETRY_BASE_DELAY_MS = 500;

/**
 * Thrown when a chunk fails after exhausting retries. Carries the session
 * state needed to resume: pass `sessionId` back into
 * {@link uploadToIPFSChunked}'s `resumeSessionId` option to continue from
 * the next unsent chunk instead of re-uploading the whole file.
 */
export class ChunkedUploadError extends Error {
  sessionId: string;
  uploadedChunks: number;
  totalChunks: number;
  retryAfterSec?: number;

  constructor(
    message: string,
    sessionId: string,
    uploadedChunks: number,
    totalChunks: number,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'ChunkedUploadError';
    this.sessionId = sessionId;
    this.uploadedChunks = uploadedChunks;
    this.totalChunks = totalChunks;
    this.retryAfterSec = retryAfterSec;
  }
}

/**
 * `uploading` covers the byte-transfer of chunks to our server, which has
 * real, granular progress. `processing` covers the server assembling the
 * chunks and pinning the result to IPFS/Pinata via `/complete` — a single
 * request with no sub-progress, so it's surfaced as a distinct phase rather
 * than a progress percentage that would otherwise appear stuck at 100%.
 */
export type ChunkedUploadPhase = 'uploading' | 'processing';

export interface ChunkedUploadStatus {
  receivedChunks: number[];
  totalChunks: number;
}

export async function getChunkedUploadStatus(
  sessionId: string,
): Promise<ChunkedUploadStatus> {
  const response = await axios.get<ChunkedUploadStatus>(
    '/api/ipfs/upload/status',
    { params: { sessionId } },
  );
  return response.data;
}

export interface ChunkedUploadOptions {
  /** Called after each chunk is confirmed uploaded, with overall progress in [0, 1]. */
  onProgress?: (fraction: number) => void;
  /** Called when the upload transitions between phases. */
  onPhaseChange?: (phase: ChunkedUploadPhase) => void;
  /**
   * Resume a previously started (and since-failed) session instead of
   * calling /init again — skips straight to uploading whatever chunks the
   * server doesn't already have.
   */
  resumeSessionId?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function uploadChunkWithRetry(
  sessionId: string,
  chunkIndex: number,
  chunk: Blob,
  totalChunks: number,
): Promise<void> {
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_CHUNK_RETRIES; attempt++) {
    try {
      const form = new FormData();
      form.append('sessionId', sessionId);
      form.append('chunkIndex', String(chunkIndex));
      form.append('chunk', chunk);

      await axios.post('/api/ipfs/upload/chunk', form);
      return;
    } catch (err) {
      lastError = err;

      if (axios.isAxiosError(err) && err.response?.status === 429) {
        const retryAfterSec = parseRetryAfter(
          err.response.headers?.get('retry-after'),
        );
        throw new ChunkedUploadError(
          `Rate limited while uploading chunk ${chunkIndex}`,
          sessionId,
          chunkIndex,
          totalChunks,
          retryAfterSec,
        );
      }

      if (attempt < MAX_CHUNK_RETRIES - 1) {
        await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
      }
    }
  }

  throw new ChunkedUploadError(
    `Failed to upload chunk ${chunkIndex} after ${MAX_CHUNK_RETRIES} attempts`,
    sessionId,
    chunkIndex,
    totalChunks,
  );
}

/**
 * Upload a file to IPFS in fixed-size chunks with per-chunk retries and
 * resumable session state.
 *
 * @param file    - The file to upload.
 * @param options - Progress/phase callbacks and optional resume session id.
 * @returns The IPFS CID string assigned by the pinning service.
 */
export async function uploadToIPFSChunked(
  file: File,
  options: ChunkedUploadOptions = {},
): Promise<string> {
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));

  let sessionId = options.resumeSessionId;
  let uploadedChunks = 0;

  if (!sessionId) {
    try {
      const { data } = await axios.post('/api/ipfs/upload/init', {
        fileName: file.name,
        fileSize: file.size,
        totalChunks,
      });
      sessionId = data.sessionId as string;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        const retryAfterSec = parseRetryAfter(
          err.response.headers?.get('retry-after'),
        );
        throw new ChunkedUploadError(
          'Rate limited while initialising upload',
          '',
          0,
          totalChunks,
          retryAfterSec,
        );
      }
      throw err;
    }
  }

  options.onPhaseChange?.('uploading');

  for (let i = uploadedChunks; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE_BYTES;
    const chunk = file.slice(start, start + CHUNK_SIZE_BYTES);

    await uploadChunkWithRetry(sessionId, i, chunk, totalChunks);
    uploadedChunks = i + 1;
    options.onProgress?.(uploadedChunks / totalChunks);
  }

  options.onPhaseChange?.('processing');

  try {
    const { data } = await axios.post('/api/ipfs/upload/complete', {
      sessionId,
      totalChunks,
    });
    return data.cid as string;
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 429) {
      const retryAfterSec = parseRetryAfter(
        err.response.headers?.get('retry-after'),
      );
      throw new ChunkedUploadError(
        'Rate limited while finalising upload',
        sessionId,
        uploadedChunks,
        totalChunks,
        retryAfterSec,
      );
    }
    throw err;
  }
}
