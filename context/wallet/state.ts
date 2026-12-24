import type { WalletProvider } from '@/lib/walletAdapters';

/**
 * Explicit wallet session state machine (issue #1814, step 1 of the
 * WalletContext decomposition). Pure and React-free so every transition —
 * including invalid ones — is unit-testable. See
 * docs/development/wallet-state-machine.md for the diagram.
 *
 *   idle ─CONNECT_REQUESTED→ connecting ─WALLET_CONNECTED→ authenticating
 *   authenticating ─AUTH_SUCCEEDED→ authenticated
 *   authenticated ─ACCOUNT_CHANGED(other key)→ mismatched
 *   authenticated ─SESSION_EXPIRED→ expired
 *   any ─DISCONNECTED→ idle
 */

export type WalletStatus =
  | 'idle'
  | 'restoring'
  | 'connecting'
  | 'authenticating'
  | 'authenticated'
  | 'mismatched'
  | 'expired';

export interface WalletMachineState {
  status: WalletStatus;
  provider: WalletProvider | null;
  /** Address the wallet extension currently reports. */
  publicKey: string | null;
  /** Address the SEP-10 session cookie was issued to. */
  sessionWallet: string | null;
  /** Unix ms when the session expires, if authenticated. */
  expiresAt: number | null;
  error: string | null;
  /** Set when the last event was not valid in the state it arrived in. */
  rejectedEvent: WalletEvent['type'] | null;
}

export type WalletEvent =
  | { type: 'RESTORE_STARTED' }
  | {
      type: 'SESSION_RESTORED';
      provider: WalletProvider;
      publicKey: string;
      sessionWallet: string;
      expiresAt: number;
    }
  | { type: 'RESTORE_EMPTY' }
  | { type: 'CONNECT_REQUESTED'; provider: WalletProvider }
  | { type: 'WALLET_CONNECTED'; publicKey: string }
  | { type: 'CONNECT_FAILED'; error: string }
  | { type: 'AUTH_SUCCEEDED'; sessionWallet: string; expiresAt: number }
  | { type: 'AUTH_FAILED'; error: string }
  | { type: 'SESSION_REFRESHED'; expiresAt: number }
  | { type: 'ACCOUNT_CHANGED'; publicKey: string }
  | { type: 'SESSION_EXPIRED' }
  | { type: 'DISCONNECTED' };

export const initialWalletState: WalletMachineState = {
  status: 'restoring',
  provider: null,
  publicKey: null,
  sessionWallet: null,
  expiresAt: null,
  error: null,
  rejectedEvent: null,
};

const IDLE: WalletMachineState = { ...initialWalletState, status: 'idle' };

/** Which events each state accepts. Anything else is rejected (no-op). */
export const TRANSITIONS: Record<
  WalletStatus,
  ReadonlyArray<WalletEvent['type']>
> = {
  idle: ['CONNECT_REQUESTED', 'RESTORE_STARTED', 'DISCONNECTED'],
  restoring: [
    'SESSION_RESTORED',
    'RESTORE_EMPTY',
    'SESSION_EXPIRED',
    'CONNECT_REQUESTED',
    'DISCONNECTED',
  ],
  connecting: ['WALLET_CONNECTED', 'CONNECT_FAILED', 'DISCONNECTED'],
  authenticating: ['AUTH_SUCCEEDED', 'AUTH_FAILED', 'DISCONNECTED'],
  authenticated: [
    'SESSION_REFRESHED',
    'ACCOUNT_CHANGED',
    'SESSION_EXPIRED',
    'DISCONNECTED',
  ],
  mismatched: [
    'ACCOUNT_CHANGED',
    'CONNECT_REQUESTED',
    'SESSION_EXPIRED',
    'DISCONNECTED',
  ],
  expired: ['CONNECT_REQUESTED', 'DISCONNECTED'],
};

export function canTransition(
  status: WalletStatus,
  event: WalletEvent['type'],
): boolean {
  return TRANSITIONS[status].includes(event);
}

export function walletReducer(
  state: WalletMachineState,
  event: WalletEvent,
): WalletMachineState {
  if (!canTransition(state.status, event.type)) {
    return state.rejectedEvent === event.type
      ? state
      : { ...state, rejectedEvent: event.type };
  }
  const base = { ...state, rejectedEvent: null };

  switch (event.type) {
    case 'RESTORE_STARTED':
      return { ...IDLE, status: 'restoring' };
    case 'SESSION_RESTORED':
      return {
        ...base,
        status:
          event.publicKey === event.sessionWallet
            ? 'authenticated'
            : 'mismatched',
        provider: event.provider,
        publicKey: event.publicKey,
        sessionWallet: event.sessionWallet,
        expiresAt: event.expiresAt,
        error: null,
      };
    case 'RESTORE_EMPTY':
    case 'DISCONNECTED':
      return IDLE;
    case 'CONNECT_REQUESTED':
      return { ...IDLE, status: 'connecting', provider: event.provider };
    case 'WALLET_CONNECTED':
      return {
        ...base,
        status: 'authenticating',
        publicKey: event.publicKey,
        error: null,
      };
    case 'CONNECT_FAILED':
    case 'AUTH_FAILED':
      return { ...IDLE, error: event.error };
    case 'AUTH_SUCCEEDED':
      return {
        ...base,
        status: 'authenticated',
        sessionWallet: event.sessionWallet,
        expiresAt: event.expiresAt,
        error: null,
      };
    case 'SESSION_REFRESHED':
      return { ...base, expiresAt: event.expiresAt };
    case 'ACCOUNT_CHANGED':
      return {
        ...base,
        publicKey: event.publicKey,
        status:
          event.publicKey === state.sessionWallet
            ? 'authenticated'
            : 'mismatched',
      };
    case 'SESSION_EXPIRED':
      return {
        ...base,
        status: 'expired',
        sessionWallet: null,
        expiresAt: null,
      };
  }
}

/** Derives the boolean flags `useWallet()` already exposes, from one status. */
export function selectWalletFlags(state: WalletMachineState) {
  return {
    isConnecting:
      state.status === 'connecting' || state.status === 'authenticating',
    isRestoringSession: state.status === 'restoring',
    isAuthenticated: state.status === 'authenticated',
    sessionMismatch: state.status === 'mismatched',
    sessionExpired: state.status === 'expired',
  };
}
