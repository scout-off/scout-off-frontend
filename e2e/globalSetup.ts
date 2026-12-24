/**
 * Playwright globalSetup — starts the server-side Soroban RPC mock before
 * the Next.js dev/prod server boots (issue #1824).
 *
 * The mock server URL is written to process.env.MOCK_RPC_URL so the
 * playwright.config.ts webServer env block can inject it into the Next.js
 * process as NEXT_PUBLIC_SOROBAN_RPC and SOROBAN_RPC_URL.
 *
 * The server handle is stored on globalThis so globalTeardown can close it.
 */

import { startMockRpcServer, MOCK_RPC_DEFAULT_PORT } from './mock-rpc-server';

declare global {
  // eslint-disable-next-line no-var
  var __mockRpcServer: Awaited<ReturnType<typeof startMockRpcServer>>;
}

export default async function globalSetup() {
  const port = process.env.MOCK_RPC_PORT
    ? parseInt(process.env.MOCK_RPC_PORT, 10)
    : MOCK_RPC_DEFAULT_PORT;

  const server = await startMockRpcServer(port);
  globalThis.__mockRpcServer = server;

  // Make the URL available to playwright.config.ts's webServer env.
  process.env.MOCK_RPC_URL = server.url;

  // eslint-disable-next-line no-console
  console.log(`[mock-rpc] Server started at ${server.url}`);
}
