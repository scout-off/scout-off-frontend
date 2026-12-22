import type { Meta, StoryObj } from '@storybook/react';
import { userEvent, within } from '@storybook/testing-library';
import { DataDeletionModal } from './DataDeletionModal';

const meta: Meta<typeof DataDeletionModal> = {
  title: 'Player/DataDeletionModal',
  component: DataDeletionModal,
  parameters: {
    layout: 'centered',
  },
  argTypes: {
    open: { control: 'boolean' },
    onOpenChange: { action: 'onOpenChange' },
    walletAddress: { control: 'text' },
    confirmationPhrase: { control: 'text' },
  },
};

export default meta;

type Story = StoryObj<typeof DataDeletionModal>;

const FAKE_WALLET = 'GAAAAABfakeWalletAddressForStorybookOnly000000000000000000';
const FAKE_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';

const baseArgs = {
  walletAddress: FAKE_WALLET,
  confirmationPhrase: 'DELETE',
  cid: FAKE_CID,
};

export const Closed: Story = {
  args: {
    ...baseArgs,
    open: false,
  },
};

export const OpenInitialStep: Story = {
  args: {
    ...baseArgs,
    open: true,
  },
};

export const TypingConfirmationPhrase: Story = {
  args: {
    ...baseArgs,
    open: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox');
    await userEvent.type(input, 'DELETE');
  },
};

export const Submitting: Story = {
  args: {
    ...baseArgs,
    open: true,
    isSubmitting: true,
  },
};

export const ErrorState: Story = {
  args: {
    ...baseArgs,
    open: true,
    error: 'Failed to submit data deletion request. Please try again.',
  },
};

export const Success: Story = {
  args: {
    ...baseArgs,
    open: true,
    success: true,
  },
};
