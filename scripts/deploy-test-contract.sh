#!/usr/bin/env bash
set -euo pipefail

NETWORK_RPC="${SOROBAN_RPC_URL:-http://localhost:8000/soroban/rpc}"
NETWORK_PASSPHRASE="${NETWORK_PASSPHRASE:-Standalone Network ; February 2017}"
ADMIN_SECRET="${E2E_ADMIN_SECRET:-SCPANKCFBC37JOMXJWFBP6BPQXMZB56YOICLQ3JSQKIOFNKGNQCR}"

echo "Deploying test contract to local Soroban..."

# Fund the admin account via friendbot
curl -s "http://localhost:8000/friendbot?addr=${ADMIN_SECRET}" >/dev/null 2>&1 || true

WASM_PATH="${CONTRACT_WASM_PATH:-}"
if [ -n "$WASM_PATH" ] && [ -f "$WASM_PATH" ]; then
  CONTRACT_ID=$(stellar contract deploy \
    --wasm "$WASM_PATH" \
    --source "$ADMIN_SECRET" \
    --rpc-url "$NETWORK_RPC" \
    --network-passphrase "$NETWORK_PASSPHRASE" 2>&1 | tail -1)
else
  # Fallback: use the well-known all-zeros placeholder contract address
  CONTRACT_ID="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4"
fi

echo "CONTRACT_ID=$CONTRACT_ID"
export E2E_CONTRACT_ID="$CONTRACT_ID"

# Write to GITHUB_OUTPUT when running in CI
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "E2E_CONTRACT_ID=$CONTRACT_ID" >>"$GITHUB_OUTPUT"
fi

# Write to GITHUB_ENV when running in CI
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "E2E_CONTRACT_ID=$CONTRACT_ID" >>"$GITHUB_ENV"
fi
