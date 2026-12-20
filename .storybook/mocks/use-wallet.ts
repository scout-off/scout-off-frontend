// Storybook has no WalletProvider in the story tree, and the real useWallet()
// throws without one. Stories that render wallet-dependent components (e.g.
// ReferralPanel) set a fixed public key here; everything else falls through to
// the real hook so existing stories keep their behaviour.
import * as actual from '../../hooks/useWallet';

let walletMock: { publicKey: string | null } | null = null;

export function mockWallet(mock: { publicKey: string | null } | null): void {
  walletMock = mock;
}

export const useWallet: typeof actual.useWallet = () =>
  walletMock
    ? ({ ...actual.useWallet(), ...walletMock } as ReturnType<
        typeof actual.useWallet
      >)
    : actual.useWallet();
