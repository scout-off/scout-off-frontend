import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, waitFor, within } from '@storybook/test';
import BackupWalletModal from './BackupWalletModal';

const meta: Meta<typeof BackupWalletModal> = {
  title: 'Player/BackupWalletModal',
  component: BackupWalletModal,
  tags: ['autodocs'],
  args: {
    isOpen: true,
    onClose: fn(),
  },
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof BackupWalletModal>;

const VALID_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const INVALID_ADDRESS = 'GAAAA-not-a-valid-stellar-address';
const FAKE_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';

export const OpenNoBackupWallet: Story = {
  name: 'Open – no backup wallet linked',
  args: {
    isOpen: true,
    backupWallet: null,
  },
};

export const InvalidAddress: Story = {
  name: 'Invalid Stellar address (validation error)',
  args: {
    isOpen: true,
    backupWallet: null,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox');
    await userEvent.clear(input);
    await userEvent.type(input, INVALID_ADDRESS);
    await waitFor(() =>
      expect(canvas.getByText(/invalid/i)).toBeInTheDocument(),
    );
  },
};

export const ValidAddressReady: Story = {
  name: 'Valid address ready to link',
  args: {
    isOpen: true,
    backupWallet: null,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = await canvas.findByRole('textbox');
    await userEvent.clear(input);
    await userEvent.type(input, VALID_ADDRESS);
    await waitFor(() =>
      expect(canvas.queryByText(/invalid/i)).not.toBeInTheDocument(),
    );
  },
};

export const ExistingBackupWallet: Story = {
  name: 'Existing backup wallet with remove option',
  args: {
    isOpen: true,
    backupWallet: {
      address: VALID_ADDRESS,
      cid: FAKE_CID,
    },
  },
};

export const Submitting: Story = {
  name: 'Submitting',
  args: {
    isOpen: true,
    backupWallet: null,
    isSubmitting: true,
  },
};

export const ErrorState: Story = {
  name: 'Error state',
  args: {
    isOpen: true,
    backupWallet: null,
    error: 'Failed to link backup wallet. Please try again.',
  },
};
