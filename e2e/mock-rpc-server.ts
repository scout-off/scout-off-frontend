/**
 * Server-side Soroban RPC mock for Playwright e2e (issue #1824).
 *
 * Runs as a lightweight Node HTTP server during e2e test runs. Both the
 * Next.js server components and the browser can point at it, ensuring a
 * single source of truth for all RPC responses.
 *
 * Usage:
 *   The server is started by e2e/globalSetup.ts before Playwright launches
 *   the Next.js dev server. It listens on MOCK_RPC_PORT (default 8765) and
 *   the Playwright config injects NEXT_PUBLIC_SOROBAN_RPC and the server-side
 *   RPC URL via SOROBAN_RPC_URL env vars.
 *
 * Per-test overrides:
 *   POST /control with body { method, response } to override the response for
 *   a specific RPC method for the next call only. Useful for injecting errors
 *   (e.g. "this player does not exist") or simulating RPC 503 responses.
 *
 *   POST /control/reset to clear all overrides.
 *
 * Shared fixture source:
 *   The mock uses the same DEFAULT_PLAYER and default responses as
 *   e2e/fixtures/mock-contract.ts so the browser-side and server-side mocks
 *   can't diverge.
 */

import * as http from 'http';
import { Networks, xdr, nativeToScVal, StrKey } from '@stellar/stellar-sdk';

export const MOCK_RPC_DEFAULT_PORT = 8765;

export const LATEST_LEDGER = 1_000;
export const NETWORK_PASSPHRASE = Networks.TESTNET;

/** Shared fixture — mirrors mock-contract.ts's DEFAULT_PLAYER. */
export const DEFAULT_PLAYER = {
  id: 'P12345',
  wallet: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  vitals: {
    name: 'Test Player',
    age: 25,
    position: 'ST',
    region: 'nigeria',
    nationality: 'Nigeria',
  },
  ipfsHash: '',
  progressLevel: 1,
  milestones: [],
  createdAt: 1_700_000_000,
};

/** Encode a JS value as ScVal for mock responses. */
function scv(value: unknown): xdr.ScVal {
  if (value === null || value === undefined) return xdr.ScVal.scvVoid();
  if (typeof value === 'boolean')
    return value ? xdr.ScVal.scvBool(true) : xdr.ScVal.scvBool(false);
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return nativeToScVal(value, { type: 'u32' });
  }
  if (typeof value === 'string') return xdr.ScVal.scvString(value);
  if (Array.isArray(value)) return xdr.ScVal.scvVec(value.map(scv));
  if (typeof value === 'object') {
    return xdr.ScVal.scvMap(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map(
          (key) =>
            new xdr.ScMapEntry({
              key: xdr.ScVal.scvSymbol(key),
              val: scv((value as Record<string, unknown>)[key]),
            }),
        ),
    );
  }
  return xdr.ScVal.scvVoid();
}

function successResultXdr(): string {
  return xdr.TransactionResult.transactionResultSuccess(
    xdr.TransactionResultResult.txSuccess([]),
  )
    .toXDR('base64');
}

/** Default simulateTransaction result: success, return DEFAULT_PLAYER. */
function defaultSimulateResult(): unknown {
  const retval = scv(DEFAULT_PLAYER);
  return {
    results: [
      {
        auth: [],
        xdr: retval.toXDR('base64'),
      },
    ],
    cost: { cpuInsns: '0', memBytes: '0' },
    latestLedger: LATEST_LEDGER,
  };
}

/** Default getLatestLedger result. */
function defaultLatestLedger(): unknown {
  return { id: 'mock-rpc', protocolVersion: 21, sequence: LATEST_LEDGER };
}

/** Default getLedgerEntries result: empty (player not found). */
function defaultLedgerEntriesNotFound(): unknown {
  return { entries: [], latestLedger: LATEST_LEDGER };
}

/** Map of one-shot overrides: method → response object. */
const methodOverrides = new Map<string, unknown>();

/** Map of permanent overrides (not consumed on use). */
const permanentOverrides = new Map<string, unknown>();

function getOverride(method: string): unknown | undefined {
  if (methodOverrides.has(method)) {
    const val = methodOverrides.get(method);
    methodOverrides.delete(method);
    return val;
  }
  return permanentOverrides.get(method);
}

function handleRpc(body: {
  jsonrpc: string;
  id: unknown;
  method: string;
  params?: unknown;
}): { status: number; result?: unknown; error?: unknown } {
  const override = getOverride(body.method);
  if (override !== undefined) {
    // An override shaped as { error: ... } returns a JSON-RPC error.
    if (
      override !== null &&
      typeof override === 'object' &&
      'error' in (override as object)
    ) {
      return { status: 200, error: (override as Record<string, unknown>).error };
    }
    return { status: 200, result: override };
  }

  switch (body.method) {
    case 'simulateTransaction':
      return { status: 200, result: defaultSimulateResult() };
    case 'sendTransaction': {
      const txXdr =
        typeof body.params === 'object' &&
        body.params !== null &&
        'transaction' in (body.params as object)
          ? (body.params as Record<string, unknown>).transaction
          : '';
      const hash = Buffer.from(String(txXdr).slice(0, 32)).toString('hex');
      return {
        status: 200,
        result: {
          status: 'PENDING',
          hash,
          latestLedger: LATEST_LEDGER,
          latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)),
        },
      };
    }
    case 'getTransaction':
      return {
        status: 200,
        result: {
          status: 'NOT_FOUND',
          latestLedger: LATEST_LEDGER,
        },
      };
    case 'getLatestLedger':
      return { status: 200, result: defaultLatestLedger() };
    case 'getLedgerEntries':
      return { status: 200, result: defaultLedgerEntriesNotFound() };
    case 'getNetwork':
      return {
        status: 200,
        result: { passphrase: NETWORK_PASSPHRASE, protocolVersion: 21 },
      };
    case 'getHealth':
      return { status: 200, result: { status: 'healthy' } };
    case 'getEvents':
      return {
        status: 200,
        result: { events: [], latestLedger: LATEST_LEDGER },
      };
    default:
      return { status: 200, result: null };
  }
}

export interface MockRpcServer {
  url: string;
  close(): Promise<void>;
}

export function startMockRpcServer(
  port: number = MOCK_RPC_DEFAULT_PORT,
): Promise<MockRpcServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let rawBody = '';
      req.on('data', (chunk: Buffer) => {
        rawBody += chunk.toString();
      });
      req.on('end', () => {
        // Control endpoint for per-test overrides.
        if (req.method === 'POST' && req.url === '/control/reset') {
          methodOverrides.clear();
          permanentOverrides.clear();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        if (req.method === 'POST' && req.url === '/control') {
          try {
            const { method, response, permanent } = JSON.parse(rawBody) as {
              method: string;
              response: unknown;
              permanent?: boolean;
            };
            if (permanent) {
              permanentOverrides.set(method, response);
            } else {
              methodOverrides.set(method, response);
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } catch {
            res.writeHead(400);
            res.end('Bad request');
          }
          return;
        }

        // JSON-RPC endpoint.
        if (req.method === 'POST') {
          let body: {
            jsonrpc: string;
            id: unknown;
            method: string;
            params?: unknown;
          };
          try {
            body = JSON.parse(rawBody);
          } catch {
            res.writeHead(400);
            res.end('Invalid JSON');
            return;
          }

          const { status, result, error } = handleRpc(body);
          const rpcResponse: Record<string, unknown> = {
            jsonrpc: '2.0',
            id: body.id,
          };
          if (error !== undefined) {
            rpcResponse.error = error;
          } else {
            rpcResponse.result = result;
          }
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(rpcResponse));
          return;
        }

        res.writeHead(405);
        res.end('Method Not Allowed');
      });
    });

    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${port}`;
      resolve({
        url,
        close: () =>
          new Promise<void>((res, rej) =>
            server.close((err) => (err ? rej(err) : res())),
          ),
      });
    });
  });
}
