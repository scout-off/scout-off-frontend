import type { Meta, StoryObj } from '@storybook/react';
import { fn, userEvent, within } from '@storybook/test';
import TrialOfferForm from './TrialOfferForm';
import { useTrialOffer } from '@/hooks/useTrialOffer';

// TrialOfferForm reads its submit state from useTrialOffer (a contract-call
// hook), so each story swaps the hook's return value to drive the visual
// states deterministically and offline.
type TrialOfferHook = ReturnType<typeof useTrialOffer>;

const baseHook: TrialOfferHook = {
  logTrialOffer: fn(async () => 'tx-hash') as unknown as TrialOfferHook['logTrialOffer'],
  loading: false,
  error: null,
  txHash: null,
};

function withHook(overrides: Partial<TrialOfferHook> = {}) {
  const value: TrialOfferHook = { ...baseHook, ...overrides };
  function Decorator(Story: React.ComponentType) {
    const original = useTrialOffer;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (useTrialOffer as any) = () => value;
    try {
      return <Story />;
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (useTrialOffer as any) = original;
    }
  }
  return Decorator;
}

const meta: Meta<typeof TrialOfferForm> = {
  title: 'Components/Scout/TrialOfferForm',
  component: TrialOfferForm,
  tags: ['autodocs'],
  args: { playerId: 'player-123', onSuccess: fn() },
};
export default meta;
type Story = StoryObj<typeof TrialOfferForm>;

/** Empty form with no errors or transaction status. */
export const Empty: Story = {
  decorators: [withHook()],
};

/** Validation error shown after submitting with a blank club name. */
export const ValidationError: Story = {
  decorators: [withHook()],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole('button', { name: /Submit Trial Offer/i }),
    );
  },
};

/** Submit button in its loading state while the contract call is in flight. */
export const Submitting: Story = {
  decorators: [withHook({ loading: true })],
};

/** Contract call failed — error surfaced through TransactionStatus. */
export const ContractError: Story = {
  decorators: [
    withHook({
      error: 'Contract call failed: insufficient balance',
      txHash: null,
    }),
  ],
};

/** Contract call succeeded — success status with a transaction hash. */
export const Success: Story = {
  decorators: [
    withHook({
      txHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    }),
  ],
};
