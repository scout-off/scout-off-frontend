import type { Readable } from 'stream';
import { BACKEND_WRITE_TIMEOUT_MS, pinTimeoutMs } from '@/lib/httpClient';
import {
  getMissingPinataEnvVars,
  getPinataCredentials,
} from '@/lib/pinataConfig';
import { buildStreamingMultipartBody } from '@/lib/streamingMultipart';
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

const API = 'https://api.pinata.cloud';
const NAME = 'pinata';
const LABEL = 'Pinata';
const HEALTH_TIMEOUT_MS = 5_000;

/** CIDv1 implies raw leaves; Pinata's chunker is already 256 KiB fixed-size. */
const PINATA_OPTIONS = { cidVersion: 1 };

function authHeaders(): Record<string, string> {
  const credentials = getPinataCredentials();
  if (!credentials) {
    throw new PinningError(
      'Pinata credentials not configured (PINATA_API_KEY / PINATA_SECRET missing)',
      { provider: NAME, retryable: true },
    );
  }
  return {
    pinata_api_key: credentials.apiKey,
    pinata_secret_api_key: credentials.secret,
  };
}

interface PinResponse {
  IpfsHash?: string;
  PinSize?: number;
}

async function pinFile(
  stream: Readable,
  opts: PinFileOptions,
): Promise<{ cid: string; size: number }> {
  const headers = authHeaders();
  const body = buildStreamingMultipartBody(
    multipartBoundary(),
    opts.filename,
    opts.contentType,
    opts.size,
    () => stream,
    { pinataOptions: JSON.stringify(PINATA_OPTIONS) },
  );
  const data = await providerFetch(
    {
      provider: NAME,
      label: LABEL,
      url: `${API}/pinning/pinFileToIPFS`,
      init: {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': body.contentType,
          'Content-Length': String(body.contentLength),
        },
        body: body.stream as unknown as BodyInit,
        duplex: 'half',
      },
      timeoutMs: opts.timeoutMs ?? pinTimeoutMs(opts.size),
    },
    (res) => res.json() as Promise<PinResponse>,
  );
  if (!data.IpfsHash) throw malformedResponse(NAME, LABEL, 'IpfsHash');
  return { cid: data.IpfsHash, size: data.PinSize ?? opts.size };
}

async function pinJson(
  obj: unknown,
  opts: PinJsonOptions = {},
): Promise<{ cid: string }> {
  const data = await providerFetch(
    {
      provider: NAME,
      label: LABEL,
      url: `${API}/pinning/pinJSONToIPFS`,
      init: {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pinataContent: obj,
          pinataOptions: PINATA_OPTIONS,
          ...(opts.name ? { pinataMetadata: { name: opts.name } } : {}),
        }),
      },
      timeoutMs: opts.timeoutMs ?? pinTimeoutMs(0),
    },
    (res) => res.json() as Promise<PinResponse>,
  );
  if (!data.IpfsHash) throw malformedResponse(NAME, LABEL, 'IpfsHash');
  return { cid: data.IpfsHash };
}

async function unpin(cid: string): Promise<void> {
  await providerFetch(
    {
      provider: NAME,
      label: LABEL,
      url: `${API}/pinning/unpin/${encodeURIComponent(cid)}`,
      init: { method: 'DELETE', headers: authHeaders() },
      timeoutMs: BACKEND_WRITE_TIMEOUT_MS,
    },
    async () => undefined,
  );
}

async function checkHealth(): Promise<ProviderHealthReport> {
  try {
    await providerFetch(
      {
        provider: NAME,
        label: LABEL,
        url: `${API}/data/testAuthentication`,
        init: { headers: authHeaders() },
        timeoutMs: HEALTH_TIMEOUT_MS,
      },
      async () => undefined,
    );
    return { status: 'ok' };
  } catch (err) {
    const status = (err as PinningError).status;
    return {
      // Reachable but refusing our keys is a config problem, not an outage.
      status: status === 401 || status === 403 ? 'degraded' : 'down',
      error: status ? `Pinata returned HTTP ${status}` : (err as Error).message,
    };
  }
}

export const pinataProvider: PinningProvider = {
  name: NAME,
  label: LABEL,
  missingEnvVars: getMissingPinataEnvVars,
  pinFile,
  pinJson,
  unpin,
  health: async () => (await checkHealth()).status,
  checkHealth,
};
