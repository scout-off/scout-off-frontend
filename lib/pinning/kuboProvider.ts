import { Readable } from 'stream';
import { BACKEND_WRITE_TIMEOUT_MS, pinTimeoutMs } from '@/lib/httpClient';
import { buildStreamingMultipartBody } from '@/lib/streamingMultipart';
import { fetchContentStream } from '@/lib/uploadVerification';
import {
  malformedResponse,
  multipartBoundary,
  providerFetch,
} from './providerFetch';
import {
  PinningError,
  type PinFileOptions,
  type PinJsonOptions,
  type PinningProvider,
  type ProviderHealthReport,
} from './types';

/**
 * Self-hosted Kubo node, through its RPC API (`/api/v0`, POST only). The API
 * gives full control of the node, so it must never be reachable from the
 * public internet: keep it on a private network, or behind KUBO_API_TOKEN
 * (Kubo's `API.Authorizations` bearer auth).
 */
const NAME = 'kubo';
const LABEL = 'Kubo';
const HEALTH_TIMEOUT_MS = 5_000;

/** Must keep producing the same CIDs as Pinata; see docs/ipfs-pinning.md. */
const ADD_PARAMS = {
  pin: 'true',
  'cid-version': '1',
  'raw-leaves': 'true',
  chunker: 'size-262144',
  hash: 'sha2-256',
  'wrap-with-directory': 'false',
  progress: 'false',
};

function missingEnvVars(): string[] {
  return process.env.KUBO_API_URL?.trim() ? [] : ['KUBO_API_URL'];
}

function endpoint(command: string, params: Record<string, string>): string {
  const base = process.env.KUBO_API_URL?.trim();
  if (!base) {
    throw new PinningError('Kubo not configured (KUBO_API_URL missing)', {
      provider: NAME,
      retryable: true,
    });
  }
  const query = new URLSearchParams(params).toString();
  return `${base.replace(/\/+$/, '')}/api/v0/${command}${query ? `?${query}` : ''}`;
}

function authHeaders(): Record<string, string> {
  const token = process.env.KUBO_API_TOKEN?.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

interface AddResponse {
  Hash?: string;
  Size?: string;
}

/** `add` answers with one JSON object per line; the last one is the root. */
function parseAddResponse(text: string): AddResponse {
  const lines = text.split('\n').filter((line) => line.trim());
  return JSON.parse(lines[lines.length - 1] ?? '{}') as AddResponse;
}

async function pinFile(
  stream: Readable,
  opts: PinFileOptions,
): Promise<{ cid: string; size: number }> {
  const url = endpoint('add', ADD_PARAMS);
  const body = buildStreamingMultipartBody(
    multipartBoundary(),
    opts.filename,
    opts.contentType,
    opts.size,
    () => stream,
  );
  const data = await providerFetch(
    {
      provider: NAME,
      label: LABEL,
      url,
      init: {
        method: 'POST',
        headers: {
          ...authHeaders(),
          'Content-Type': body.contentType,
          'Content-Length': String(body.contentLength),
        },
        body: body.stream as unknown as BodyInit,
        duplex: 'half',
      },
      timeoutMs: opts.timeoutMs ?? pinTimeoutMs(opts.size),
    },
    async (res) => parseAddResponse(await res.text()),
  );
  if (!data.Hash) throw malformedResponse(NAME, LABEL, 'Hash');
  return { cid: data.Hash, size: Number(data.Size) || opts.size };
}

async function pinJson(
  obj: unknown,
  opts: PinJsonOptions = {},
): Promise<{ cid: string }> {
  // The same bytes Pinata stores for `pinataContent`.
  const bytes = Buffer.from(JSON.stringify(obj));
  const { cid } = await pinFile(Readable.from([bytes], { objectMode: false }), {
    filename: 'metadata.json',
    contentType: 'application/json',
    size: bytes.length,
    timeoutMs: opts.timeoutMs,
  });
  return { cid };
}

async function unpin(cid: string): Promise<void> {
  try {
    await providerFetch(
      {
        provider: NAME,
        label: LABEL,
        url: endpoint('pin/rm', { arg: cid }),
        init: { method: 'POST', headers: authHeaders() },
        timeoutMs: BACKEND_WRITE_TIMEOUT_MS,
      },
      async () => undefined,
    );
  } catch (err) {
    // Kubo answers 500 for a CID that is already unpinned: nothing to do.
    if (err instanceof PinningError && /not pinned/i.test(err.message)) return;
    throw err;
  }
}

async function checkHealth(): Promise<ProviderHealthReport> {
  try {
    await providerFetch(
      {
        provider: NAME,
        label: LABEL,
        url: endpoint('version', {}),
        init: { method: 'POST', headers: authHeaders() },
        timeoutMs: HEALTH_TIMEOUT_MS,
      },
      async () => undefined,
    );
    return { status: 'ok' };
  } catch (err) {
    const status = (err as PinningError).status;
    return {
      status: status === 401 || status === 403 ? 'degraded' : 'down',
      error: status ? `Kubo returned HTTP ${status}` : (err as Error).message,
    };
  }
}

export const kuboProvider: PinningProvider = {
  name: NAME,
  label: LABEL,
  missingEnvVars,
  pinFile,
  pinJson,
  unpin,
  health: async () => (await checkHealth()).status,
  checkHealth,
  // Read back from the node itself: during a Pinata outage the public gateway
  // may be down too, and a fresh pin takes time to be found by others.
  readContent: (cid) =>
    fetchContentStream(endpoint('cat', { arg: cid }), {
      method: 'POST',
      headers: authHeaders(),
    }),
};
