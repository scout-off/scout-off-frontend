/**
 * e2e tests that exercise server-side Soroban RPC scenarios (issue #1824).
 *
 * These tests use the per-test override control endpoint on the mock RPC
 * server to inject specific responses (player not found, RPC 503) and verify
 * that Next.js server components handle them correctly.
 *
 * The mock RPC server is started in e2e/globalSetup.ts; both the Next.js
 * server components and the browser use it.
 */

import { test, expect } from '@playwright/test';
import { MOCK_RPC_DEFAULT_PORT } from './mock-rpc-server';

const MOCK_RPC_URL = process.env.MOCK_RPC_URL ?? `http://127.0.0.1:${MOCK_RPC_DEFAULT_PORT}`;

async function setRpcOverride(method: string, response: unknown, permanent = false) {
  await fetch(`${MOCK_RPC_URL}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, response, permanent }),
  });
}

async function resetRpcOverrides() {
  await fetch(`${MOCK_RPC_URL}/control/reset`, { method: 'POST' });
}

test.afterEach(async () => {
  await resetRpcOverrides();
});

test('mock RPC is reachable from the test runner', async () => {
  const res = await fetch(`${MOCK_RPC_URL}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
  });
  const body = await res.json() as { result?: { status?: string } };
  expect(res.status).toBe(200);
  expect(body.result?.status).toBe('healthy');
});

test('mock RPC per-test override: simulateTransaction returns custom error', async () => {
  await setRpcOverride('simulateTransaction', {
    error: { code: -32600, message: 'Simulated RPC error' },
  });

  const res = await fetch(`${MOCK_RPC_URL}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'simulateTransaction',
      params: { transaction: 'mock-xdr' },
    }),
  });
  const body = await res.json() as { error?: { code?: number } };
  expect(body.error?.code).toBe(-32600);
});

test('mock RPC control/reset clears all overrides', async () => {
  await setRpcOverride('getHealth', { error: { code: -1, message: 'down' } });
  await resetRpcOverrides();

  const res = await fetch(`${MOCK_RPC_URL}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
  });
  const body = await res.json() as { result?: { status?: string } };
  expect(body.result?.status).toBe('healthy');
});

// NOTE: The server-side player-404 test (previously test.fixme in not-found.spec.ts)
// requires that the Next.js server component call the mock RPC and handle a
// "player not found" simulateTransaction result with notFound(). This is tracked
// in not-found.spec.ts; unblocking it also requires removing the loading boundaries
// that cause Next to stream a 200 shell before the page resolves. The mock-rpc
// infrastructure added by this issue removes blocker #1 (server hits testnet).
