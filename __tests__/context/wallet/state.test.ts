import {
  TRANSITIONS,
  WalletEvent,
  WalletMachineState,
  WalletStatus,
  canTransition,
  initialWalletState,
  selectWalletFlags,
  walletReducer,
} from '@/context/wallet/state';

const A = 'GAAAA';
const B = 'GBBBB';

const SAMPLE_EVENTS: Record<WalletEvent['type'], WalletEvent> = {
  RESTORE_STARTED: { type: 'RESTORE_STARTED' },
  SESSION_RESTORED: {
    type: 'SESSION_RESTORED',
    provider: 'freighter',
    publicKey: A,
    sessionWallet: A,
    expiresAt: 10,
  },
  RESTORE_EMPTY: { type: 'RESTORE_EMPTY' },
  CONNECT_REQUESTED: { type: 'CONNECT_REQUESTED', provider: 'freighter' },
  WALLET_CONNECTED: { type: 'WALLET_CONNECTED', publicKey: A },
  CONNECT_FAILED: { type: 'CONNECT_FAILED', error: 'rejected' },
  AUTH_SUCCEEDED: { type: 'AUTH_SUCCEEDED', sessionWallet: A, expiresAt: 10 },
  AUTH_FAILED: { type: 'AUTH_FAILED', error: 'bad sig' },
  SESSION_REFRESHED: { type: 'SESSION_REFRESHED', expiresAt: 20 },
  ACCOUNT_CHANGED: { type: 'ACCOUNT_CHANGED', publicKey: B },
  SESSION_EXPIRED: { type: 'SESSION_EXPIRED' },
  DISCONNECTED: { type: 'DISCONNECTED' },
};

const run = (
  events: WalletEvent[],
  from: WalletMachineState = initialWalletState,
) => events.reduce(walletReducer, from);

const at = (status: WalletStatus): WalletMachineState => ({
  ...initialWalletState,
  status,
  provider: 'freighter',
  publicKey: A,
  sessionWallet:
    status === 'authenticated' || status === 'mismatched' ? A : null,
});

describe('walletReducer (#1814)', () => {
  it('happy path: idle → connecting → authenticating → authenticated', () => {
    const s = run([
      SAMPLE_EVENTS.RESTORE_EMPTY,
      SAMPLE_EVENTS.CONNECT_REQUESTED,
      SAMPLE_EVENTS.WALLET_CONNECTED,
      SAMPLE_EVENTS.AUTH_SUCCEEDED,
    ]);
    expect(s).toMatchObject({
      status: 'authenticated',
      publicKey: A,
      sessionWallet: A,
      expiresAt: 10,
    });
  });

  it('restore with matching wallet authenticates; with a different wallet is mismatched', () => {
    expect(run([SAMPLE_EVENTS.SESSION_RESTORED]).status).toBe('authenticated');
    expect(
      run([{ ...SAMPLE_EVENTS.SESSION_RESTORED, publicKey: B } as WalletEvent])
        .status,
    ).toBe('mismatched');
  });

  it('account switch moves authenticated → mismatched and back', () => {
    const mism = walletReducer(
      at('authenticated'),
      SAMPLE_EVENTS.ACCOUNT_CHANGED,
    );
    expect(mism.status).toBe('mismatched');
    expect(
      walletReducer(mism, { type: 'ACCOUNT_CHANGED', publicKey: A }).status,
    ).toBe('authenticated');
  });

  it('expiry clears the session and requires reconnect', () => {
    const s = walletReducer(at('authenticated'), SAMPLE_EVENTS.SESSION_EXPIRED);
    expect(s).toMatchObject({
      status: 'expired',
      sessionWallet: null,
      expiresAt: null,
    });
    expect(walletReducer(s, SAMPLE_EVENTS.CONNECT_REQUESTED).status).toBe(
      'connecting',
    );
  });

  it('failures return to idle with the error', () => {
    expect(
      walletReducer(at('connecting'), SAMPLE_EVENTS.CONNECT_FAILED),
    ).toMatchObject({ status: 'idle', error: 'rejected' });
    expect(
      walletReducer(at('authenticating'), SAMPLE_EVENTS.AUTH_FAILED),
    ).toMatchObject({ status: 'idle', error: 'bad sig' });
  });

  it('refresh extends expiry only', () => {
    expect(
      walletReducer(at('authenticated'), SAMPLE_EVENTS.SESSION_REFRESHED),
    ).toMatchObject({ status: 'authenticated', expiresAt: 20 });
  });

  it('disconnect resets from every state', () => {
    for (const status of Object.keys(TRANSITIONS) as WalletStatus[]) {
      expect(walletReducer(at(status), SAMPLE_EVENTS.DISCONNECTED).status).toBe(
        'idle',
      );
    }
  });

  // Exhaustive: every (state, event) pair not in TRANSITIONS is rejected and
  // leaves the state untouched apart from `rejectedEvent`.
  const statuses = Object.keys(TRANSITIONS) as WalletStatus[];
  const events = Object.keys(SAMPLE_EVENTS) as WalletEvent['type'][];
  for (const status of statuses) {
    for (const type of events) {
      if (canTransition(status, type)) continue;
      it(`rejects ${type} in ${status}`, () => {
        const before = at(status);
        const after = walletReducer(before, SAMPLE_EVENTS[type]);
        expect({ ...after, rejectedEvent: null }).toEqual(before);
        expect(after.rejectedEvent).toBe(type);
      });
    }
  }

  it('every accepted transition clears rejectedEvent', () => {
    const rejected = walletReducer(at('idle'), SAMPLE_EVENTS.AUTH_SUCCEEDED);
    expect(rejected.rejectedEvent).toBe('AUTH_SUCCEEDED');
    expect(
      walletReducer(rejected, SAMPLE_EVENTS.CONNECT_REQUESTED).rejectedEvent,
    ).toBeNull();
  });

  it('selectWalletFlags maps statuses to the existing useWallet() booleans', () => {
    expect(selectWalletFlags(at('authenticating'))).toMatchObject({
      isConnecting: true,
      isAuthenticated: false,
    });
    expect(selectWalletFlags(at('authenticated'))).toMatchObject({
      isAuthenticated: true,
      sessionMismatch: false,
    });
    expect(selectWalletFlags(at('mismatched')).sessionMismatch).toBe(true);
    expect(selectWalletFlags(initialWalletState).isRestoringSession).toBe(true);
  });
});
