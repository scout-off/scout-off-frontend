import { Readable } from 'stream';
import { NextRequest } from 'next/server';
import { privateJson } from '@/lib/httpResponses';
import { getSessionWallet } from '@/lib/session';
import { checkRateLimit } from '@/lib/rateLimit';
import { isValidCid, normalizeCid } from '@/lib/cid';
import { createRequestLogger } from '@/lib/logger';
import {
  describePinningConfigProblems,
  isPinningConfigured,
  PINNING_NOT_CONFIGURED_ERROR,
  pinFile,
} from '@/lib/pinning';
import {
  extractPosterFrameFromBuffer,
  isPlaceholderFrame,
  posterCacheKey,
} from '@/lib/videoPosterFrame';
import { sha256Hex } from '@/lib/uploadVerification';

export const runtime = 'nodejs';

/**
 * POST /api/ipfs/upload/poster
 *
 * Generates a server-side poster-frame thumbnail for a highlight video at
 * upload time (issue #1481), eliminating per-viewer range requests and
 * client-side canvas decoding.
 *
 * Request body (JSON):
 *   { videoCid: string, seekSeconds?: number }
 *
 * The endpoint:
 *   1. Fetches the first 8 MB of the video from the configured IPFS gateway
 *      (a targeted byte-range request — the entire file is never downloaded).
 *   2. Calls `extractPosterFrameFromBuffer()` to detect the container format
 *      and produce a JPEG thumbnail (or a deterministic placeholder for
 *      unrecognised containers).
 *   3. Pins the resulting JPEG to IPFS (lib/pinning) and returns its CID.
 *
 * The poster CID is stable: pinning the same bytes always yields the same
 * CID, so concurrent calls for the same video are idempotent and the result
 * is automatically cached at the gateway layer.
 *
 * Response:
 *   201 { posterCid: string, width: number, height: number,
 *          timestampSeconds: number, cacheKey: string }
 *   400 { error: string }  — missing / invalid body or videoCid
 *   401 { error: string }  — no signed-in wallet session
 *   429 { error: string }  — rate limited
 *   501 { error: string }  — server-side frame extraction not available
 *   502 { error: string }  — gateway or pinning failure
 *   503 { error: string }  — no pinning provider configured
 */
const RATE_LIMIT = { limit: 10, windowMs: 60 * 1000 };

/** Byte range to fetch from the IPFS gateway for container scanning. */
const HEADER_SCAN_BYTES = 8 * 1024 * 1024;

/**
 * Tail bytes fetched in a second range request so MP4 files whose `moov`
 * atom sits after `mdat` (non-faststart layout) can still be parsed. The
 * `moov` atom is normally a few hundred KB; 2 MB covers the common case
 * without downloading the whole file.
 */
const TAIL_SCAN_BYTES = 2 * 1024 * 1024;

/**
 * Fetch a byte range from the IPFS gateway. Returns the bytes plus the total
 * size reported by the gateway (from `Content-Range`), when available.
 */
async function fetchRange(
  url: string,
  start: number,
  end: number,
): Promise<{ bytes: Uint8Array; totalSize: number | null }> {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}` },
  });
  if (!response.ok && response.status !== 206) {
    throw new Error(`Gateway range request failed (status ${response.status})`);
  }
  const arrayBuffer = await response.arrayBuffer();
  let totalSize: number | null = null;
  const contentRange = response.headers.get('content-range');
  if (contentRange) {
    const match = /\/(\d+)$/.exec(contentRange);
    if (match) totalSize = Number(match[1]);
  }
  return { bytes: new Uint8Array(arrayBuffer), totalSize };
}

export async function POST(req: NextRequest) {
  const log = createRequestLogger(req);
  if (!isPinningConfigured()) {
    log.error(
      'No IPFS pinning provider configured; poster generation disabled',
      {
        reason: describePinningConfigProblems(),
      },
    );
    return privateJson(
      { error: PINNING_NOT_CONFIGURED_ERROR },
      { status: 503 },
    );
  }

  // Pinning spends this deployment's pinning quota, so callers must hold a
  // session — mirrors the other IPFS upload routes.
  const wallet = getSessionWallet(req);
  if (!wallet) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }
  const rl = await checkRateLimit(`ipfs-poster:wallet:${wallet}`, RATE_LIMIT);
  if (rl.limited) {
    const retryAfter = rl.retryAfterSec ?? 60;
    return privateJson(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return privateJson({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { videoCid: rawVideoCid, seekSeconds } = (body ?? {}) as Record<
    string,
    unknown
  >;

  if (typeof rawVideoCid !== 'string' || !rawVideoCid.trim()) {
    return privateJson({ error: 'videoCid is required' }, { status: 400 });
  }
  // Validate before the value is interpolated into the gateway URL so callers
  // can't shape arbitrary upstream requests (path traversal, query injection).
  if (!isValidCid(rawVideoCid)) {
    return privateJson({ error: 'Invalid videoCid' }, { status: 400 });
  }
  const videoCid = normalizeCid(rawVideoCid);

  const seek =
    typeof seekSeconds === 'number' && Number.isFinite(seekSeconds)
      ? Math.max(0, seekSeconds)
      : 1;

  const cacheKey = posterCacheKey(videoCid, seek);

  // Fetch the leading bytes of the video from the IPFS gateway.
  // We use a byte-range request so we never download the whole file.
  const gatewayBase =
    process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? 'https://gateway.pinata.cloud/ipfs';
  const videoUrl = `${gatewayBase.replace(/\/$/, '')}/${encodeURIComponent(videoCid)}`;

  let videoBytes: Uint8Array;
  let totalSize: number | null;
  try {
    const head = await fetchRange(videoUrl, 0, HEADER_SCAN_BYTES - 1);
    videoBytes = head.bytes;
    totalSize = head.totalSize;
  } catch (err) {
    log.error('Gateway fetch error', {
      videoCid,
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      { error: 'Failed to fetch video from IPFS gateway' },
      { status: 502 },
    );
  }

  // Handle the `moov`-after-`mdat` layout: if the file is larger than the
  // header scan and the leading bytes don't contain a `moov` atom, fetch the
  // tail so the extractor can locate the metadata. Failures here are
  // non-fatal — the extractor will fall back to the placeholder.
  if (totalSize !== null && totalSize > videoBytes.length) {
    const hasMoov = containsAscii(videoBytes, 'moov');
    if (!hasMoov) {
      const tailStart = Math.max(
        videoBytes.length,
        totalSize - TAIL_SCAN_BYTES,
      );
      try {
        const tail = await fetchRange(videoUrl, tailStart, totalSize - 1);
        videoBytes = concatBytes(videoBytes, tail.bytes);
      } catch (err) {
        log.warn('Gateway tail fetch failed; poster may fall back', {
          videoCid,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // Extract poster frame from the scanned bytes.
  let frame: Awaited<ReturnType<typeof extractPosterFrameFromBuffer>>;
  try {
    frame = await extractPosterFrameFromBuffer(videoBytes, seek);
  } catch {
    // Non-faststart MP4 (moov after mdat): a client-side poster still works,
    // so report it as unprocessable rather than a server error. The thrown
    // message is not echoed back to the client.
    return privateJson({ error: 'Unsupported video layout' }, { status: 422 });
  }

  // Real frame extraction isn't implemented yet (see lib/videoPosterFrame.ts):
  // the extractor only returns a 1×1 placeholder. Don't pin it — a stored
  // placeholder CID would replace the working client-side poster with a black
  // square for every viewer. Callers keep using the client-side fallback.
  if (isPlaceholderFrame(frame)) {
    return privateJson(
      { error: 'Server-side poster extraction is not available yet' },
      { status: 501 },
    );
  }

  // Pin the JPEG to IPFS.
  let posterCid: string;
  try {
    const posterBuffer = frame.jpeg;
    const filename = `poster-${cacheKey}.jpg`;
    ({ cid: posterCid } = await pinFile(
      {
        open: () => Readable.from([posterBuffer], { objectMode: false }),
        filename,
        contentType: 'image/jpeg',
        size: posterBuffer.length,
        sha256: sha256Hex(posterBuffer),
      },
      log,
    ));
  } catch (err) {
    log.error('Poster pin failed', {
      videoCid,
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      { error: 'Failed to pin poster to IPFS' },
      { status: 502 },
    );
  }

  return privateJson(
    {
      posterCid,
      width: frame.width,
      height: frame.height,
      timestampSeconds: frame.timestampSeconds,
      cacheKey,
    },
    { status: 201 },
  );
}

/** Cheap ASCII substring scan over a byte buffer (no decoding). */
function containsAscii(bytes: Uint8Array, needle: string): boolean {
  const n = needle.length;
  if (n === 0 || bytes.length < n) return false;
  const first = needle.charCodeAt(0);
  for (let i = 0; i <= bytes.length - n; i++) {
    if (bytes[i] !== first) continue;
    let match = true;
    for (let j = 1; j < n; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
