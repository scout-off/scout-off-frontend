# Wallet session state machine

Issue #1814, step 1. `context/WalletContext.tsx` (924 lines) tracks its session with about a dozen independent `useState` flags. Many flag combinations are impossible but can still be represented. For example, `isConnecting && isAuthenticated` can be true at the same time, and an account mismatch can be hidden by a stale flag.

`context/wallet/state.ts` replaces those implicit states with one explicit, pure reducer. It is unit-tested exhaustively in `__tests__/context/wallet/state.test.ts`, which covers every accepted transition and every rejected one.

```mermaid
stateDiagram-v2
    [*] --> restoring
    restoring --> authenticated: SESSION_RESTORED (wallet == session)
    restoring --> mismatched: SESSION_RESTORED (wallet != session)
    restoring --> idle: RESTORE_EMPTY
    restoring --> expired: SESSION_EXPIRED
    idle --> connecting: CONNECT_REQUESTED
    connecting --> authenticating: WALLET_CONNECTED
    connecting --> idle: CONNECT_FAILED
    authenticating --> authenticated: AUTH_SUCCEEDED
    authenticating --> idle: AUTH_FAILED
    authenticated --> authenticated: SESSION_REFRESHED
    authenticated --> mismatched: ACCOUNT_CHANGED (other key)
    mismatched --> authenticated: ACCOUNT_CHANGED (session key)
    mismatched --> connecting: CONNECT_REQUESTED
    authenticated --> expired: SESSION_EXPIRED
    mismatched --> expired: SESSION_EXPIRED
    expired --> connecting: CONNECT_REQUESTED
    note right of idle: DISCONNECTED from any state returns to idle
```

## Rules

- **Invalid events are no-ops.** An event that is not listed for the current state in `TRANSITIONS` leaves the state unchanged. It only records the event in `rejectedEvent`, so it can be logged with `clientLogger` rather than thrown. Today `restoreSession` throws to control its flow; this rule replaces that.
- **`selectWalletFlags`** derives the existing `useWallet()` booleans (`isConnecting`, `isAuthenticated`, `isRestoringSession`, `sessionMismatch`) from the single `status`. The public `useWallet()` return shape therefore stays the same during the migration.

## Migration plan

Each step below is one PR, as the issue asks.

1. **This PR:** land the reducer, its tests and this diagram. No behaviour change.
2. Create `context/wallet/useSessionLifecycle.ts` for restore, refresh, expiry and cross-tab broadcast. It dispatches `RESTORE_*`, `SESSION_REFRESHED` and `SESSION_EXPIRED`.
3. Create `context/wallet/useWalletConnection.ts` for adapter connect and disconnect and address probing. It dispatches `CONNECT_*`, `WALLET_CONNECTED` and `ACCOUNT_CHANGED`.
4. Reduce `WalletContext.tsx` to a thin provider that composes steps 2 and 3, using `useReducer(walletReducer, initialWalletState)`.

`console.*` calls are already gone from `WalletContext.tsx` (it uses `lib/clientLogger.ts`). The new modules must keep it that way.
