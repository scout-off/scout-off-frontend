import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, waitFor, within } from '@storybook/test';
import ArchiveProfileModal from './ArchiveProfileModal';

const TEST_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const TEST_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';

const meta: Meta<typeof ArchiveProfileModal> = {
  title: 'Player/ArchiveProfileModal',
  component: ArchiveProfileModal,
  tags: ['autodocs'],
  args: {
    isOpen: true,
    onClose: fn(),
    onConfirm: fn(),
    address: TEST_ADDRESS,
    cid: TEST_CID,
    isArchived: false,
    isSubmitting: false,
    error: null,
  },
  argTypes: {
    isOpen: { control: 'boolean' },
    isArchived: { control: 'boolean' },
    isSubmitting: { control: 'boolean' },
    error: { control: 'text' },
    address: { control: 'text' },
    cid: { control: 'text' },
    onClose: { action: 'closed' },
    onConfirm: { action: 'confirmed' },
  },
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof ArchiveProfileModal>;

export const ArchiveConfirmation: Story = {
  name: 'Archive confirmation (public profile)',
  args: {
    isArchived: false,
  },
};

export const UnarchiveConfirmation: Story = {
  name: 'Unarchive confirmation (archived profile)',
  args: {
    isArchived: true,
  },
};

export const Submitting: Story = {
  name: 'Submitting',
  args: {
    isArchived: false,
    isSubmitting: true,
  },
};

export const Error: Story = {
  name: 'Error',
  args: {
    isArchived: false,
    error: 'Failed to archive profile. Please try again.',
  },
};

export const ConfirmInteraction: Story = {
  name: 'Confirm interaction (play)',
  tags: ['play-fn'],
  args: {
    isArchived: false,
    onConfirm: fn(),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const dialog = await canvas.findByRole('dialog');
    const confirmButton = await within(dialog).findByRole('button', {
      name: /archive/i,
    });
    await userEvent.click(confirmButton);
    await waitFor(() => expect(args.onConfirm).toHaveBeenCalled());
  },
};
