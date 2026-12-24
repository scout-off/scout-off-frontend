import { Readable } from 'stream';
import { NextRequest } from 'next/server';
import { apiError, ApiErrorCode } from '@/lib/apiErrors';
import { privateJson } from '@/lib/httpResponses';
import {
  prepareStreamedAssembly,
  cleanupSession,
  getSessionStatus,
  isSessionOwner,
  SizeMismatchError,
} from '@/lib/chunkedUploadStore';
import {
  detectFileType,
  isDeclaredTypeCompatible,
  bufToHex,
} from '@/lib/fileSignature';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { getSessionWallet } from '@/lib/session';
import { createRequestLogger } from '@/lib/logger';
import { withRouteTelemetry } from '@/lib/telemetry';
import {
  describePinningConfigProblems,
  isPinningConfigured,
  PINNING_NOT_CONFIGURED_ERROR,
  pinFile,
  PinningError,
} from '@/lib/pinning';
import { UploadVerificationError } from '@/lib/uploadVerification';

export const runtime = 'nodejs';

/**
 * POST /api/ipfs/upload/complete
 *
 * Streams every chunk of a session to IPFS as one multipart file upload
 * without ever concatenating the file into memory (issue #1295):
 *
 *  1. `prepareStreamedAssembly()` validates the session, asserts stored
 *     bytes === declared fileSize from SQLite aggregates, and precomputes
 *     the sha256 over one-at-a-time chunk reads.
 *  2. MIME + magic-byte gates run on the streamed header *before* any byte
 *     is pinned.
 *  3. The multipart body streams boundary headers, then each chunk in
 *     order, then the closing boundary — the pinning provider receives
 *     exactly one complete file in one request (lib/pinning).
 *  4. Integrity verification compares the assembly digest against a
 *     streamed hash of what is served back (issue #699, streamed).
 *
 * The session is cleaned up only after pinning + verification succeed (or
 * on 400-class validation failures); pin/verification failures preserve
 * it so a retry skips re-uploading chunks.
 */
const RATE_LIMIT = { limit: 20, windowMs: 60 * 1000 };

const ALLOWED_MIME_PREFIXES = ['image/', 'video/'];

async function postCompleteUpload(req: NextRequest) {
  const log = createRequestLogger(req);
  if (!isPinningConfigured()) {
    log.error('No IPFS pinning provider configured; uploads disabled', {
      reason: describePinningConfigProblems(),
    });
    return privateJson(
      { error: PINNING_NOT_CONFIGURED_ERROR },
      { status: 503 },
    );
  }
  const wallet = getSessionWallet(req);
  const ip = getClientIp(req);
  const key = wallet ? `wallet:${wallet}` : ip;
  const rl = await checkRateLimit(`ipfs-upload-complete:${key}`, RATE_LIMIT);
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

  const { sessionId } = (body ?? {}) as Record<string, unknown>;
  if (typeof sessionId !== 'string' || !sessionId) {
    return privateJson({ error: 'sessionId is required' }, { status: 400 });
  }

  if (!(await isSessionOwner(sessionId, getSessionWallet(req)))) {
    // 404 rather than 403 so a foreign caller can't probe session existence.
    return privateJson(
      { error: 'Upload session not found or expired' },
      { status: 404 },
    );
  }

  let assembly;
  try {
    assembly = await prepareStreamedAssembly(sessionId);
  } catch (err) {
    log.warn('Failed to assemble upload', {
      sessionId,
      reason: err instanceof Error ? err.message : String(err),
    });
    // The store already dropped the poisoned session; the client must restart.
    if (err instanceof SizeMismatchError) {
      return privateJson(
        {
          error:
            'Uploaded size does not match the declared file size. Please restart the upload.',
        },
        { status: 400 },
      );
    }
    const session = await getSessionStatus(sessionId).catch(() => null);
    if (session) {
      const received = session.receivedChunks.length;
      const total = session.totalChunks;
      return apiError(
        ApiErrorCode.UPLOAD_INCOMPLETE,
        400,
        `Incomplete upload: received ${received}/${total} chunks`,
        { received, total },
      );
    }
    return apiError(
      ApiErrorCode.UPLOAD_SESSION_NOT_FOUND,
      400,
      'Upload session not found or expired',
    );
  }

  const { filename, fileType } = assembly;

  const mimeAllowed = ALLOWED_MIME_PREFIXES.some((prefix) =>
    fileType.toLowerCase().startsWith(prefix),
  );
  if (!mimeAllowed) {
    await cleanupSession(sessionId);
    return privateJson(
      {
        error: `File type "${fileType}" is not allowed. Only image/* and video/* files are accepted.`,
      },
      { status: 400 },
    );
  }

  // Magic-byte gate on the streamed header — before any byte is pinned.
  const header = new Uint8Array(assembly.header);
  // Detected family must match the declared prefix (issue #1329).
  const detected = detectFileType(header);
  if (!detected || !isDeclaredTypeCompatible(fileType, detected)) {
    await cleanupSession(sessionId);
    log.warn('Rejected spoofed MIME type', {
      type: fileType,
      detected: detected?.mime ?? null,
      ip,
      header: bufToHex(header),
    });
    return privateJson(
      {
        error:
          'File content does not match its declared type. Upload rejected.',
      },
      { status: 400 },
    );
  }

  // Pin, then confirm the pinned bytes match the assembly digest (issue #699,
  // streamed for #1295). Neither side is ever buffered; see lib/pinning.
  let cid: string;
  try {
    ({ cid } = await pinFile(
      {
        open: () => Readable.from(assembly.chunks(), { objectMode: false }),
        filename,
        contentType: fileType,
        size: assembly.totalBytes,
        sha256: assembly.sha256,
      },
      log,
    ));
  } catch (err) {
    // Deliberately don't clean up the session here: the assembled chunks are
    // still valid, so a client retrying /complete after a transient provider
    // or gateway failure shouldn't have to re-upload every chunk.
    log.error('IPFS upload failed', {
      ip,
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      {
        error:
          err instanceof UploadVerificationError
            ? err.message
            : 'Failed to upload file to IPFS',
      },
      { status: err instanceof PinningError && err.timedOut ? 504 : 502 },
    );
  }

  await cleanupSession(sessionId);
  return privateJson({ cid });
}

export const POST = withRouteTelemetry(
  postCompleteUpload,
  '/api/ipfs/upload/complete',
);
