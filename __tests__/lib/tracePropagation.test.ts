/** @jest-environment node */
import {
  getRequestContext,
  outboundHeaders,
  runWithRequestContext,
} from '@/lib/requestContext';
import {
  currentTraceHeaders,
  isOwnService,
  isValidRequestId,
  sentryPropagationTargets,
} from '@/lib/tracePropagation';

const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const ULID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const TRACEPARENT = `00-${TRACE_ID}-00f067aa0ba902b7-01`;

const BACKEND = 'https://api.scoutoff.test';
const INDEXER = 'http://indexer.internal:3001';
const THIRD_PARTIES = [
  'https://api.coingecko.com/api/v3/simple/price',
  'https://api.pinata.cloud/pinning/pinFileToIPFS',
  'https://soroban-testnet.stellar.org',
  'https://horizon-testnet.stellar.org/accounts/x',
  // Look-alikes of our own hosts.
  'https://api.scoutoff.test.evil.example/x',
  'https://evil.example/https://api.scoutoff.test/',
  'http://api.scoutoff.test/x',
  'not a url',
];

const ORIGINAL_ENV = process.env;

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://app.scoutoff.test/api/x', { headers });
}

beforeEach(() => {
  process.env = {
    ...ORIGINAL_ENV,
    NEXT_PUBLIC_API_URL: BACKEND,
    INDEXER_API_URL_INTERNAL: INDEXER,
  };
  delete process.env.TRACE_PROPAGATION_ORIGINS;
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe('isValidRequestId', () => {
  it.each([UUID, UUID.toUpperCase(), ULID])('accepts %s', (id) => {
    expect(isValidRequestId(id)).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['missing', null],
    ['free text', 'incoming-id-123'],
    ['prefixed', `backend-${UUID}`],
    ['oversized', UUID.repeat(500)],
    ['log injection', `${UUID}\n{"level":"error"}`],
    ['two joined headers', `${UUID}, ${UUID}`],
    ['ULID with an excluded letter', '01ARZ3NDEKTSV4RRFFQ69G5FAU'],
  ])('rejects %s', (_label, id) => {
    expect(isValidRequestId(id)).toBe(false);
  });
});

describe('getRequestContext', () => {
  it('keeps a valid id and trace, and replaces an invalid id', () => {
    const context = getRequestContext(
      makeRequest({ 'x-request-id': ULID, traceparent: TRACEPARENT }),
    );
    expect(context.requestId).toBe(ULID);
    expect(context.trace.traceId).toBe(TRACE_ID);

    const replaced = getRequestContext(makeRequest({ 'x-request-id': 'nope' }));
    expect(isValidRequestId(replaced.requestId)).toBe(true);
  });

  it('gives one request the same generated ids every time', () => {
    const req = makeRequest();
    expect(getRequestContext(req)).toBe(getRequestContext(req));
    expect(getRequestContext(req).requestId).not.toBe(
      getRequestContext(makeRequest()).requestId,
    );
  });
});

describe('outboundHeaders', () => {
  const req = makeRequest({ 'x-request-id': UUID, traceparent: TRACEPARENT });

  it.each([`${BACKEND}/players`, `${INDEXER}/events`])(
    'sends the request id and a child span to %s',
    (url) => {
      const headers = outboundHeaders(req, url);
      expect(headers['x-request-id']).toBe(UUID);
      expect(headers.traceparent).toMatch(
        new RegExp(`^00-${TRACE_ID}-[0-9a-f]{16}-01$`),
      );
      expect(headers.traceparent).not.toBe(TRACEPARENT);
    },
  );

  it.each(THIRD_PARTIES)('sends nothing to %s', (url) => {
    expect(outboundHeaders(req, url)).toEqual({});
    runWithRequestContext(req, () => {
      expect(currentTraceHeaders(url)).toEqual({});
    });
  });

  it('allows extra origins through TRACE_PROPAGATION_ORIGINS', () => {
    process.env.TRACE_PROPAGATION_ORIGINS = 'http://rpc.internal:8000, bad';
    expect(isOwnService('http://rpc.internal:8000/soroban')).toBe(true);
    expect(isOwnService('http://rpc.internal:9000')).toBe(false);
  });
});

describe('currentTraceHeaders', () => {
  it('is empty outside a request', () => {
    expect(currentTraceHeaders(BACKEND)).toEqual({});
  });

  it('keeps concurrent requests apart across awaits', async () => {
    const run = (id: string, ms: number) =>
      runWithRequestContext(makeRequest({ 'x-request-id': id }), async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return currentTraceHeaders(BACKEND)['x-request-id'];
      });
    expect(await Promise.all([run(UUID, 10), run(ULID, 1)])).toEqual([
      UUID,
      ULID,
    ]);
  });
});

describe('sentryPropagationTargets', () => {
  const matches = (url: string) =>
    sentryPropagationTargets().some((target) => target.test(url));

  it('matches our services and nothing else', () => {
    expect(matches(`${BACKEND}/players`)).toBe(true);
    expect(matches(BACKEND)).toBe(true);
    expect(matches(`${INDEXER}/events?limit=1`)).toBe(true);
    for (const url of THIRD_PARTIES) expect(matches(url)).toBe(false);
  });
});
