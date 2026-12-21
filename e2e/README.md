# E2E Tests

End-to-end tests use [Playwright](https://playwright.dev) against a running ScoutOff frontend.

## Test files

| File | Contract-gated | Description |
|------|---------------|-------------|
| `session-lifecycle.spec.ts` | Partial | Basic session flows; contract-dependent flows are gated |
| `wallet-connect-registration.spec.ts` | Yes | Full wallet connect → player registration flow |
| `a11y-critical-flows.spec.ts` | Yes | WCAG 2.1 AA keyboard accessibility on critical paths |

## CI setup

The `.github/workflows/e2e-soroban.yml` workflow:

1. Starts a local `stellar/quickstart` container with Soroban RPC enabled (pinned to `v0.0.1-preview.1`).
2. Waits for the RPC health endpoint (`http://localhost:8000/health`).
3. Funds test wallets via the local friendbot.
4. Runs `scripts/deploy-test-contract.sh` to deploy the contract and captures `E2E_CONTRACT_ID`.
5. Builds and starts the Next.js app pointed at the local RPC.
6. Runs `npx playwright test` with the gated specs enabled.
7. Uploads Playwright traces as artifacts on failure (retained 7 days).

Flaky-test retries are capped at **1** (`retries: 1` in `playwright.config.ts`).  
Job timeout is **20 minutes**.

## Running locally

### Against local Soroban network

```bash
# 1. Start local Soroban
docker-compose -f docker-compose.test.yml up -d
# Wait until healthy: curl http://localhost:8000/health

# 2. Deploy the contract
export SOROBAN_RPC_URL=http://localhost:8000/soroban/rpc
export NETWORK_PASSPHRASE="Standalone Network ; February 2017"
bash scripts/deploy-test-contract.sh
# Copy the E2E_CONTRACT_ID from output

# 3. Start the app
export NEXT_PUBLIC_SOROBAN_RPC=http://localhost:8000/soroban/rpc
export E2E_CONTRACT_ID=<from above>
npm run dev

# 4. Run tests in another terminal
export E2E_CONTRACT_ID=<from above>
export PLAYWRIGHT_BASE_URL=http://localhost:3000
npx playwright test
```

### Against testnet

```bash
export E2E_CONTRACT_ID=<deployed-testnet-contract-id>
export NEXT_PUBLIC_SOROBAN_RPC=https://soroban-testnet.stellar.org
export PLAYWRIGHT_BASE_URL=http://localhost:3000
npm run dev &
npx playwright test
```

## Network config

The quickstart image is pinned to `stellar/quickstart:v0.0.1-preview.1` to match the protocol version the contracts target. Update this pin when upgrading the contract protocol.

The local network passphrase is `Standalone Network ; February 2017`.
