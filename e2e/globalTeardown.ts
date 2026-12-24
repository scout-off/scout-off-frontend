/**
 * Playwright globalTeardown — shuts down the server-side Soroban RPC mock
 * after the test suite finishes (issue #1824).
 */

export default async function globalTeardown() {
  if (globalThis.__mockRpcServer) {
    await globalThis.__mockRpcServer.close();
    // eslint-disable-next-line no-console
    console.log('[mock-rpc] Server stopped');
  }
}
