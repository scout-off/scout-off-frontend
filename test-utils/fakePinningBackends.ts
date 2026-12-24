import crypto from 'crypto';

/**
 * In-memory Pinata and Kubo HTTP APIs for tests, installed as global.fetch.
 *
 * Both compute the CID from the bytes and import options they actually
 * receive, the way IPFS does, so a test that compares the CIDs fails when an
 * adapter sends altered bytes or different options.
 */

const CHUNK_SIZE = 262_144;
const MAX_LINKS = 174;
const RAW = 0x55;
const DAG_PB = 0x70;

interface Block {
  /** Binary CIDv1. */
  cid: Buffer;
  fileSize: number;
  /** Cumulative DAG size. */
  dagSize: number;
}

// Buffers are copied into plain views to satisfy the DOM-lib types.
const concat = (parts: Uint8Array[]): Buffer =>
  Buffer.concat(parts.map((part) => new Uint8Array(part)));

function varint(value: number): Buffer {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return Buffer.from(out);
}

const varintField = (field: number, value: number): Buffer =>
  concat([varint(field << 3), varint(value)]);
const bytesField = (field: number, value: Buffer): Buffer =>
  concat([varint((field << 3) | 2), varint(value.length), value]);

function cidOf(codec: number, block: Buffer): Buffer {
  const digest = crypto
    .createHash('sha256')
    .update(new Uint8Array(block))
    .digest();
  return concat([Buffer.from([0x01, codec, 0x12, 0x20]), digest]);
}

/** UnixFS file node linking to its children, as DAG-PB. */
function parentOf(children: Block[]): Block {
  const fileSize = children.reduce((sum, c) => sum + c.fileSize, 0);
  const unixfs = concat([
    varintField(1, 2),
    varintField(3, fileSize),
    ...children.map((c) => varintField(4, c.fileSize)),
  ]);
  const node = concat([
    ...children.map((c) =>
      bytesField(
        2,
        concat([
          bytesField(1, c.cid),
          bytesField(2, Buffer.alloc(0)),
          varintField(3, c.dagSize),
        ]),
      ),
    ),
    bytesField(1, unixfs),
  ]);
  return {
    cid: cidOf(DAG_PB, node),
    fileSize,
    dagSize: node.length + children.reduce((sum, c) => sum + c.dagSize, 0),
  };
}

function base32(bytes: Buffer): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out;
}

/** CIDv1 of a file added with raw leaves and 256 KiB chunks. */
export function importFile(bytes: Buffer): { cid: string; dagSize: number } {
  let level: Block[] = [];
  for (let at = 0; at === 0 || at < bytes.length; at += CHUNK_SIZE) {
    const chunk = bytes.subarray(at, at + CHUNK_SIZE);
    level.push({
      cid: cidOf(RAW, chunk),
      fileSize: chunk.length,
      dagSize: chunk.length,
    });
  }
  while (level.length > 1) {
    const parents: Block[] = [];
    for (let i = 0; i < level.length; i += MAX_LINKS) {
      parents.push(parentOf(level.slice(i, i + MAX_LINKS)));
    }
    level = parents;
  }
  return { cid: `b${base32(level[0].cid)}`, dagSize: level[0].dagSize };
}

async function readBody(body: unknown): Promise<Buffer> {
  if (typeof body === 'string') return Buffer.from(body);
  const parts: Uint8Array[] = [];
  for await (const part of body as AsyncIterable<Uint8Array>) parts.push(part);
  return concat(parts);
}

/** Parts of a multipart body, keyed by field name. */
function parseMultipart(
  body: Buffer,
  contentType: string,
): Record<string, { headers: string; content: Buffer }> {
  const boundary = `--${contentType.split('boundary=')[1]}`;
  const parts: Record<string, { headers: string; content: Buffer }> = {};
  let at = body.indexOf(boundary);
  for (;;) {
    const next = body.indexOf(boundary, at + boundary.length);
    if (next === -1) return parts;
    const part = body.subarray(at + boundary.length + 2, next - 2);
    const split = part.indexOf('\r\n\r\n');
    const headers = part.subarray(0, split).toString();
    parts[/name="([^"]+)"/.exec(headers)![1]] = {
      headers,
      content: part.subarray(split + 4),
    };
    at = next;
  }
}

export type BackendName = 'pinata' | 'kubo';

export interface FakePinningBackends {
  fetch: jest.Mock;
  /** CIDs currently pinned at each provider, with their content. */
  pins: Record<BackendName, Map<string, Buffer>>;
  /** Every request, in order, as `<backend> <method> <path>`. */
  calls: string[];
  /** Headers of the last request to each provider. */
  lastHeaders: Partial<Record<BackendName, Record<string, string>>>;
  /** Headers of the last file part each provider received. */
  lastFilePart: Partial<Record<BackendName, string>>;
  /** Makes a provider answer with a status, throw, or handle the call itself. */
  fail: Partial<
    Record<
      BackendName,
      number | Error | ((init: RequestInit) => Promise<Response>)
    >
  >;
  /** Replaces the content served back for any CID. */
  corruptReads: boolean;
}

export const KUBO_URL = 'http://kubo.internal:5001';

export function installFakePinningBackends(): FakePinningBackends {
  const state: FakePinningBackends = {
    fetch: jest.fn(),
    pins: { pinata: new Map(), kubo: new Map() },
    calls: [],
    lastHeaders: {},
    lastFilePart: {},
    fail: {},
    corruptReads: false,
  };

  function store(backend: BackendName, bytes: Buffer, cidV1: boolean) {
    const { cid, dagSize } = importFile(bytes);
    // Anything but the agreed import options produces some other CID.
    const actual = cidV1 ? cid : `not-the-agreed-options-${cid}`;
    state.pins[backend].set(actual, bytes);
    return { cid: actual, dagSize };
  }

  function serve(content: Buffer | undefined): Response {
    if (!content) return new Response('not found', { status: 404 });
    return new Response(
      new Uint8Array(state.corruptReads ? Buffer.from('corrupt') : content),
    );
  }

  async function pinata(url: URL, init: RequestInit): Promise<Response> {
    const path = url.pathname;
    if (path === '/data/testAuthentication') return Response.json({});
    if (path.startsWith('/pinning/unpin/')) {
      state.pins.pinata.delete(decodeURIComponent(path.split('/').pop()!));
      return new Response('OK');
    }
    const body = await readBody(init.body);
    if (path === '/pinning/pinJSONToIPFS') {
      const json = JSON.parse(body.toString());
      const { cid, dagSize } = store(
        'pinata',
        Buffer.from(JSON.stringify(json.pinataContent)),
        json.pinataOptions?.cidVersion === 1,
      );
      return Response.json({ IpfsHash: cid, PinSize: dagSize });
    }
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Length']).toBe(String(body.length));
    const parts = parseMultipart(body, headers['Content-Type']);
    state.lastFilePart.pinata = parts.file.headers;
    const options = JSON.parse(parts.pinataOptions?.content.toString() ?? '{}');
    const { cid, dagSize } = store(
      'pinata',
      parts.file.content,
      options.cidVersion === 1,
    );
    return Response.json({ IpfsHash: cid, PinSize: dagSize });
  }

  async function kubo(url: URL, init: RequestInit): Promise<Response> {
    // Kubo's RPC API refuses anything but POST.
    if (init.method !== 'POST') return new Response('', { status: 405 });
    const arg = url.searchParams.get('arg') ?? '';
    switch (url.pathname) {
      case '/api/v0/version':
        return Response.json({ Version: '0.38.0' });
      case '/api/v0/cat':
        return serve(state.pins.kubo.get(arg));
      case '/api/v0/pin/rm':
        return state.pins.kubo.delete(arg)
          ? Response.json({ Pins: [arg] })
          : Response.json(
              { Message: 'not pinned or pinned indirectly', Type: 'error' },
              { status: 500 },
            );
      case '/api/v0/add': {
        const body = await readBody(init.body);
        const headers = init.headers as Record<string, string>;
        expect(headers['Content-Length']).toBe(String(body.length));
        const { file } = parseMultipart(body, headers['Content-Type']);
        state.lastFilePart.kubo = file.headers;
        const q = url.searchParams;
        const { cid, dagSize } = store(
          'kubo',
          file.content,
          q.get('cid-version') === '1' &&
            q.get('raw-leaves') === 'true' &&
            q.get('chunker') === `size-${CHUNK_SIZE}` &&
            q.get('wrap-with-directory') === 'false',
        );
        return new Response(
          `${JSON.stringify({ Name: cid, Hash: cid, Size: String(dagSize) })}\n`,
        );
      }
      default:
        return new Response('', { status: 404 });
    }
  }

  state.fetch.mockImplementation(
    async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      if (url.pathname.startsWith('/ipfs/')) {
        // The public gateway finds content wherever it is pinned.
        const cid = url.pathname.split('/').pop()!;
        state.calls.push(`gateway GET ${url.pathname}`);
        return serve(state.pins.pinata.get(cid) ?? state.pins.kubo.get(cid));
      }
      const backend: BackendName =
        url.origin === 'https://api.pinata.cloud' ? 'pinata' : 'kubo';
      state.calls.push(`${backend} ${init.method ?? 'GET'} ${url.pathname}`);
      state.lastHeaders[backend] = init.headers as Record<string, string>;
      const failure = state.fail[backend];
      if (typeof failure === 'function') return failure(init);
      if (typeof failure === 'number') {
        return new Response('boom', { status: failure });
      }
      if (failure) throw failure;
      return backend === 'pinata' ? pinata(url, init) : kubo(url, init);
    },
  );
  global.fetch = state.fetch as unknown as typeof fetch;
  return state;
}

/** Credentials for both providers; restore process.env afterwards. */
export function setPinningEnv(order?: string): void {
  process.env.PINATA_API_KEY = 'test-api-key';
  process.env.PINATA_SECRET = 'test-secret';
  process.env.KUBO_API_URL = `${KUBO_URL}/`;
  process.env.KUBO_API_TOKEN = 'kubo-token';
  if (order) process.env.PINNING_PROVIDERS = order;
  else delete process.env.PINNING_PROVIDERS;
}
