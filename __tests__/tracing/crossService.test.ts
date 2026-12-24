/** @jest-environment node */
/**
 * One request to an API route that calls the backend and the indexer (issue
 * #1819). The indexer is the real server; the backend is a stub that records
 * what it receives, because server/ has its own dependencies. That the real
 * backend logs the id it receives is covered in server/test/logger.test.js.
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import { NextRequest } from 'next/server';

const ADMIN = 'GADMIN0000000000000000000000000000000000000000000000000';
const VALIDATOR = `G${'A'.repeat(55)}`;
const REQUEST_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

jest.mock('@/lib/adminAuth', () => ({ requireAdminWallet: () => ADMIN }));

const listen = (server: http.Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
const close = (server: http.Server) =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });

describe('request id across services', () => {
  const ORIGINAL_ENV = process.env;
  const backendRequests: http.IncomingHttpHeaders[] = [];
  const backend = http.createServer((req, res) => {
    backendRequests.push(req.headers);
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify([
        {
          id: 1,
          name: 'Academy',
          members: [{ wallet: VALIDATOR, addedAt: 0 }],
        },
      ]),
    );
  });
  let indexer: http.Server;
  let rollup: (req: NextRequest) => Promise<Response>;

  beforeAll(async () => {
    process.env = { ...ORIGINAL_ENV };
    ({ server: indexer } = await import('@/packages/indexer/src/server'));
    process.env.API_URL_INTERNAL = await listen(backend);
    process.env.INDEXER_API_URL_INTERNAL = await listen(indexer);
    ({ GET: rollup } = await import('@/app/api/admin/academies/rollup/route'));
  });

  afterAll(async () => {
    await Promise.all([close(backend), close(indexer)]);
    process.env = ORIGINAL_ENV;
  });

  async function call(headers: Record<string, string>) {
    backendRequests.length = 0;
    const lines: Record<string, unknown>[] = [];
    const log = jest
      .spyOn(console, 'log')
      .mockImplementation((line: string) => void lines.push(JSON.parse(line)));
    const stdout = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((line) => {
        lines.push(JSON.parse(String(line)));
        return true;
      });
    try {
      const res = await rollup(
        new NextRequest('http://localhost/api/admin/academies/rollup', {
          headers,
        }),
      );
      expect(await res.json()).toMatchObject({ indexerAvailable: true });
      // The indexer logs once its response has been flushed.
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      log.mockRestore();
      stdout.mockRestore();
    }
    return {
      next: lines.find((l) => l.message === 'API route completed'),
      indexer: lines.find((l) => l.message === 'Request completed'),
      backend: backendRequests[0],
      raw: JSON.stringify(lines),
    };
  }

  it('shares the incoming request id and trace', async () => {
    const seen = await call({
      'x-request-id': REQUEST_ID,
      traceparent: `00-${TRACE_ID}-00f067aa0ba902b7-01`,
    });
    const ids = { requestId: REQUEST_ID, traceId: TRACE_ID };

    expect(seen.next).toMatchObject({
      ...ids,
      route: '/api/admin/academies/rollup',
    });
    expect(seen.indexer).toMatchObject({
      ...ids,
      route: '/validators/approval-counts',
      status: 200,
    });
    expect(seen.backend['x-request-id']).toBe(REQUEST_ID);
    expect(seen.backend.traceparent).toContain(TRACE_ID);
    expect(seen.raw).not.toContain(VALIDATOR);
  });

  it('replaces an invalid id with one new id for all of them', async () => {
    const seen = await call({ 'x-request-id': 'x'.repeat(5_000) });

    expect(seen.next!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen.indexer!.requestId).toBe(seen.next!.requestId);
    expect(seen.backend['x-request-id']).toBe(seen.next!.requestId);
  });
});
