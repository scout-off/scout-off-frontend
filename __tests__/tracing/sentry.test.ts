/** @jest-environment node */
import * as Sentry from '@sentry/nextjs';
import { NextRequest } from 'next/server';
import { onRequestError } from '@/instrumentation';
import { createRequestLogger } from '@/lib/logger';
import { scrubEvent } from '@/lib/sentryScrub';
import { withRouteTelemetry } from '@/lib/telemetry';
import { sentryPropagationTargets } from '@/lib/tracePropagation';

const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const WALLET = `G${'A'.repeat(55)}`;

const events: Sentry.ErrorEvent[] = [];
const originalFetch = global.fetch;

beforeAll(() => {
  // The real SDK, configured like sentry.server.config.ts, minus the network.
  Sentry.init({
    dsn: 'https://public@sentry.example/1',
    tracesSampleRate: 1,
    tracePropagationTargets: sentryPropagationTargets(),
    beforeSend: (event) => {
      const scrubbed = scrubEvent(event);
      if (scrubbed) events.push(scrubbed);
      return null;
    },
    beforeSendTransaction: () => null,
  });
});

afterAll(async () => {
  await Sentry.close();
});

beforeEach(() => {
  events.length = 0;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

const makeRequest = (headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/x', { headers });

describe('Sentry events from API routes', () => {
  it('carry the request id and continue the incoming trace', async () => {
    const GET = withRouteTelemetry(async (_req: NextRequest) => {
      Sentry.captureMessage(`handled for ${WALLET}`);
      throw new Error('boom');
    }, '/api/x');

    await expect(
      GET(
        makeRequest({
          'x-request-id': UUID,
          traceparent: `00-${TRACE_ID}-00f067aa0ba902b7-01`,
        }),
      ),
    ).rejects.toThrow('boom');
    await Sentry.flush();

    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.tags).toMatchObject({ request_id: UUID });
      expect(event.contexts?.trace?.trace_id).toBe(TRACE_ID);
    }
    expect(JSON.stringify(events)).not.toContain(WALLET);
  });

  it('carry the logged id when the caller sent none', async () => {
    let logged = '';
    await Sentry.withIsolationScope(async () => {
      logged = createRequestLogger(makeRequest()).requestId;
      Sentry.captureMessage('from a route without the wrapper');
    });
    await Sentry.flush();

    expect(events[0].tags).toMatchObject({ request_id: logged });
  });

  it.each([
    ['the caller id', { 'x-request-id': UUID }, UUID],
    [
      'a new id when it is invalid',
      { 'x-request-id': 'nope' },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    ],
  ])(
    'include %s for errors no handler caught',
    async (_label, headers, expected) => {
      Sentry.withIsolationScope(() =>
        onRequestError(
          new Error('unhandled'),
          { path: '/api/x', method: 'GET', headers },
          { routerKind: 'App Router', routePath: '/api/x', routeType: 'route' },
        ),
      );
      await Sentry.flush();

      expect(events[0].tags).toMatchObject({ request_id: expected });
    },
  );
});

describe('outbound calls from a wrapped route', () => {
  it('send ids to our services but not to third parties', async () => {
    process.env.NEXT_PUBLIC_API_URL = 'https://api.scoutoff.test';
    const mockFetch = jest.fn().mockResolvedValue(new Response('{}'));
    global.fetch = mockFetch as unknown as typeof fetch;
    const { getXLMBalance } = await import('@/lib/stellar');
    const { getXlmRate } = await import('@/lib/xlmRate');

    const GET = withRouteTelemetry(async (_req: NextRequest) => {
      await getXLMBalance(WALLET).catch(() => 0);
      await getXlmRate('usd').catch(() => null);
      return new Response('ok');
    }, '/api/x');
    await GET(makeRequest({ 'x-request-id': UUID }));

    expect(mockFetch.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const [, init] of mockFetch.mock.calls) {
      const headers = new Headers(init?.headers);
      for (const name of [
        'x-request-id',
        'traceparent',
        'sentry-trace',
        'baggage',
      ]) {
        expect(headers.has(name)).toBe(false);
      }
    }
  });
});
