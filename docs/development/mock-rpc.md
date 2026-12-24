# Server-side Soroban RPC Mock for E2E Tests

**Issue:** #1824

---

## Problem

`e2e/fixtures/mock-contract.ts` intercepts only browser-originated RPC calls via Playwright's `page.route()`. Server components and route handlers (e.g. the player page's SSR contract lookup) hit the **real testnet RPC** with the placeholder contract ID. This means:

- Server-rendered pages can't be tested offline.
- Errors like "player not found" or "RPC 503" can't be injected for server-side paths.
- `not-found.spec.ts` has a `test.fixme` blocker noting this gap.

---

## Solution

A lightweight Node HTTP server (`e2e/mock-rpc-server.ts`) responds to Soroban JSON-RPC calls with deterministic fixture data. It is started in `e2e/globalSetup.ts` before Playwright boots the Next.js server, and the Next.js server is pointed at it via `SOROBAN_RPC_URL` / `NEXT_PUBLIC_SOROBAN_RPC`.

### Single fixture source

`e2e/mock-rpc-server.ts` exports `DEFAULT_PLAYER` and default responses that mirror `e2e/fixtures/mock-contract.ts`, so both mocks stay in sync.

---

## Running Locally

```bash
npm run test:e2e
```

The mock RPC server starts automatically on port `8765` (configurable via `MOCK_RPC_PORT`).

---

## Per-test Overrides

Inject a custom response for the next call to any method:

```ts
// In a Playwright test:
await fetch(`${MOCK_RPC_URL}/control`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    method: 'simulateTransaction',
    response: { error: { code: -32600, message: 'player not found' } },
  }),
});
```

Reset all overrides after the test:

```ts
await fetch(`${MOCK_RPC_URL}/control/reset`, { method: 'POST' });
```

Use `permanent: true` to keep the override for all subsequent calls rather than just the next one.

---

## Architecture

```
Playwright test runner
  │
  ├─ globalSetup.ts → starts mock-rpc-server.ts on :8765
  │
  └─ webServer (Next.js dev server)
       ├─ NEXT_PUBLIC_SOROBAN_RPC=http://127.0.0.1:8765  (browser)
       └─ SOROBAN_RPC_URL=http://127.0.0.1:8765          (server components)
```

Both the browser and the server now talk to the same mock, giving a single source of truth for RPC responses.

---

## Related

- `e2e/mock-rpc-server.ts` — mock server implementation
- `e2e/globalSetup.ts` / `e2e/globalTeardown.ts` — lifecycle management
- `playwright.config.ts` — wires `globalSetup` and `SOROBAN_RPC_URL` env
- `e2e/mock-rpc-server-scenarios.spec.ts` — example tests using the mock
- `e2e/not-found.spec.ts` — `test.fixme` unblocked by this change (blocker #1 removed)
- `e2e/fixtures/mock-contract.ts` — browser-side mock (unchanged)
