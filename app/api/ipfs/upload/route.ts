import { NextRequest } from 'next/server';
import { privateJson } from '@/lib/httpResponses';
import axios from 'axios';
import { sanitize } from '@/lib/sanitize';
import { upstreamStatus } from '@/lib/httpClient';
import {
  detectFileType,
  isDeclaredTypeCompatible,
  bufToHex,
} from '@/lib/fileSignature';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { getSessionWallet } from '@/lib/session';
import { createRequestLogger } from '@/lib/logger';
import { withOutboundSpan, withRouteTelemetry } from '@/lib/telemetry';
import {
  getPinataCredentials,
  getMissingPinataEnvVars,
  PINATA_NOT_CONFIGURED_ERROR,
} from '@/lib/pinataConfig';
import {
  verifyUploadedContent,
  UploadVerificationError,
} from '@/lib/uploadVerification';
import { CAPTION_MIME, MAX_CAPTION_BYTES, validateWebVtt } from '@/lib/webvtt';

/**
 * POST /api/ipfs/upload
 *
 * Whole-file, single-request upload. For large video files on constrained
 * connections, prefer the chunked/resumable flow at
 * /api/ipfs/upload/{init,chunk,complete} (see lib/ipfs.ts's
 * uploadToIPFSChunked) — this endpoint remains for small files / direct
 * single-shot callers.
 *
 * Rate limiting: max 10 uploads per IP per 60 seconds, enforced via the
 * shared lib/rateLimit.ts (Redis-backed in production, in-memory in dev —
 * see that file for why a per-route in-memory Map isn't sufficient).
 * When exceeded, responds with 429 Too Many Requests and Retry-After header.
 *
 * Real client IP is extracted from the x-forwarded-for header.
 */
const RATE_LIMIT = 10;
const WINDOW_MS = 60 * 1000;

/** Maximum accepted file size: 100 MB */
const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024;

/** Accepted MIME type prefixes */
const ALLOWED_MIME_PREFIXES = ['image/', 'video/'];

async function postIpfsUpload(req: NextRequest) {
  const log = createRequestLogger(req);
  const pinata = getPinataCredentials();
  if (!pinata) {
    log.error('Pinata credentials missing; IPFS uploads disabled', {
      missing: getMissingPinataEnvVars().join(', '),
    });
    return privateJson({ error: PINATA_NOT_CONFIGURED_ERROR }, { status: 503 });
  }
  const wallet = getSessionWallet(req);
  const ip = getClientIp(req);
  const key = wallet ? `ipfs-upload:wallet:${wallet}` : `ipfs-upload:${ip}`;

  // Rate limiting check
  const rl = await checkRateLimit(key, {
    limit: RATE_LIMIT,
    windowMs: WINDOW_MS,
  });
  if (rl.limited) {
    log.warn('Rate limit exceeded', { ip });
    const retryAfter = rl.retryAfterSec ?? 60;
    return privateJson(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  // ── 1. Parse form data ──────────────────────────────────────────────────────
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return privateJson({ error: 'Invalid form data' }, { status: 400 });
  }

  // Server-side sanitization: strip HTML tags from any text fields that may be present
  try {
    for (const [key, value] of Array.from(form.entries())) {
      if (typeof value === 'string') {
        // overwrite with stripped value
        form.set(key, sanitize(value));
      }
    }
  } catch (e) {
    // If FormData.set isn't available in this environment, ignore — sanitization is best-effort here
  }

  const file = form.get('file') as File | null;
  if (!file) {
    return privateJson({ error: 'No file provided' }, { status: 400 });
  }

  // ── 2. Size check (issue #119) ──────────────────────────────────────────────
  if (file.size > MAX_FILE_SIZE_BYTES) {
    log.warn('Rejected oversized file', {
      size: file.size,
      type: file.type,
      ip,
    });
    return privateJson(
      {
        error: `File exceeds the 100 MB size limit (received ${(file.size / 1024 / 1024).toFixed(1)} MB)`,
      },
      { status: 400 },
    );
  }

  // ── 3. MIME type check (issue #119) ────────────────────────────────────────
  const mimeType = file.type.toLowerCase();

  // ── 3a. WebVTT caption tracks (issue #1811) ────────────────────────────────
  // Captions are text, so the magic-byte check below can't apply. Instead the
  // whole (small) file is run through the strict WebVTT validator, which
  // rejects HTML/script in cue text, before anything is pinned.
  const isCaption =
    mimeType === CAPTION_MIME || (mimeType === '' && /\.vtt$/i.test(file.name));
  if (isCaption) {
    if (file.size > MAX_CAPTION_BYTES) {
      return privateJson(
        { error: 'Caption file is too large', code: 'too_large' },
        { status: 400 },
      );
    }
    const result = validateWebVtt(await file.text());
    if (!result.ok) {
      log.warn('Rejected invalid WebVTT caption file', {
        code: result.code,
        line: result.line,
        ip,
      });
      return privateJson(
        { error: 'Invalid WebVTT caption file', code: result.code },
        { status: 400 },
      );
    }
  }

  const mimeAllowed = ALLOWED_MIME_PREFIXES.some((prefix) =>
    mimeType.startsWith(prefix),
  );
  if (!mimeAllowed && !isCaption) {
    log.warn('Rejected disallowed MIME type', {
      type: file.type,
      size: file.size,
      ip,
    });
    return privateJson(
      {
        error: `File type "${file.type}" is not allowed. Only image/* and video/* files are accepted.`,
      },
      { status: 400 },
    );
  }

  // ── 4. Magic-byte check (issue #119) ───────────────────────────────────────
  // Read only the first 12 bytes to verify the actual file format.
  const headerSlice = file.slice(0, 12);
  const headerBuffer = new Uint8Array(await headerSlice.arrayBuffer());

  // Detected family must match the declared prefix (issue #1329).
  const detected = isCaption
    ? { mime: CAPTION_MIME }
    : detectFileType(headerBuffer);
  if (
    !detected ||
    (!isCaption &&
      !isDeclaredTypeCompatible(
        mimeType,
        detected as NonNullable<ReturnType<typeof detectFileType>>,
      ))
  ) {
    log.warn('Rejected spoofed MIME type', {
      type: file.type,
      detected: detected?.mime ?? null,
      size: file.size,
      ip,
      header: bufToHex(headerBuffer),
    });
    return privateJson(
      {
        error:
          'File content does not match its declared type. Upload rejected.',
      },
      { status: 400 },
    );
  }

  // ── 5. Forward to Pinata ────────────────────────────────────────────────────
  let cid: string;
  const pinStartedAt = Date.now();
  try {
    const pinataForm = new FormData();
    // Pin with the detected MIME type, not the client-declared one.
    pinataForm.append(
      'file',
      new File([file], file.name, { type: detected.mime }),
    );

    const { data } = await withOutboundSpan(
      'pinata.pinFileToIPFS',
      { dependency: 'pinata', operation: 'pinFileToIPFS' },
      () =>
        axios.post(
          'https://api.pinata.cloud/pinning/pinFileToIPFS',
          pinataForm,
          {
            headers: {
              pinata_api_key: pinata.apiKey,
              pinata_secret_api_key: pinata.secret,
            },
          },
        ),
    );
    cid = data.IpfsHash;
    const pinMs = Date.now() - pinStartedAt;
    if (pinMs > 10_000) log.warn('Slow Pinata pin', { ip, pinMs });
  } catch (err) {
    log.error('Pinata upload failed', {
      ip,
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      { error: 'Failed to upload file to IPFS' },
      { status: upstreamStatus(err) === 504 ? 504 : 502 },
    );
  }

  // ── 6. Post-upload integrity verification (issue #699) ─────────────────────
  // Re-fetch the CID from the gateway and confirm it's byte-identical to what
  // we just sent, before telling the caller the upload succeeded — see
  // lib/uploadVerification.ts for why this checks gateway-retrievable bytes
  // rather than recomputing the CID itself.
  try {
    await withOutboundSpan(
      'ipfs.upload.verify',
      { dependency: 'ipfs-gateway', operation: 'verify-upload' },
      () =>
        file
          .arrayBuffer()
          .then((bytes) => verifyUploadedContent(cid, Buffer.from(bytes))),
    );
  } catch (err) {
    log.error('Upload verification failed', {
      ip,
      cid,
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      {
        error:
          err instanceof UploadVerificationError
            ? err.message
            : 'Upload verification failed. Please try again.',
      },
      { status: 502 },
    );
  }

  return privateJson({ cid });
}

export const POST = withRouteTelemetry(postIpfsUpload, '/api/ipfs/upload');
