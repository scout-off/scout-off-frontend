import type { Meta, StoryObj } from '@storybook/react';
import { useEffect } from 'react';
import DisputeMilestoneModal from './DisputeMilestoneModal';

const FAKE_WALLET = 'GAAAAABfakeWalletAddressForStorybookOnly000000000000000000';
const FAKE_VALIDATOR = 'GAAAAABfakeValidatorAddressForStorybookOnly0000000000000000';
const FAKE_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';

const baseMilestone = {
  id: 'milestone-1',
  title: 'Build the dispute resolution contract',
  description: 'Implement and test the on-chain dispute resolution contract.',
  validator: FAKE_VALIDATOR,
  dueDate: '2025-12-31T00:00:00.000Z',
  amount: '1000',
  status: 'pending',
  cid: FAKE_CID,
};

const meta: Meta<typeof DisputeMilestoneModal> = {
  title: 'Player/DisputeMilestoneModal',
  component: DisputeMilestoneModal,
  parameters: {
    layout: 'centered',
  },
  argTypes: {
    isOpen: { control: 'boolean' },
    onClose: { action: 'closed' },
    onSubmit: { action: 'submitted' },
    milestone: { control: 'object' },
    walletAddress: { control: 'text' },
    isSubmitting: { control: 'boolean' },
    error: { control: 'text' },
    success: { control: 'boolean' },
  },
  args: {
    isOpen: true,
    milestone: baseMilestone,
    walletAddress: FAKE_WALLET,
    isSubmitting: false,
    error: null,
    success: false,
  },
};

export default meta;

type Story = StoryObj<typeof DisputeMilestoneModal>;

export const OpenForMilestone: Story = {
  args: {
    isOpen: true,
    milestone: baseMilestone,
  },
};

export const ReasonTooShort: Story = {
  args: {
    isOpen: true,
    milestone: baseMilestone,
  },
  play: async ({ canvasElement }) => {
    const textarea = canvasElement.querySelector('textarea');
    if (textarea) {
      textarea.focus();
      textarea.value = 'too short';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const submit = canvasElement.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    submit?.click();
  },
};

export const Submitting: Story = {
  args: {
    isOpen: true,
    milestone: baseMilestone,
    isSubmitting: true,
  },
};

export const ErrorFromApi: Story = {
  args: {
    isOpen: true,
    milestone: baseMilestone,
    error: 'Failed to submit dispute. Please try again.',
  },
};

export const Success: Story = {
  args: {
    isOpen: true,
    milestone: baseMilestone,
    success: true,
  },
};

export const SubmitInteraction: Story = {
  args: {
    isOpen: true,
    milestone: baseMilestone,
  },
  play: async ({ canvasElement }) => {
    const textarea = canvasElement.querySelector('textarea');
    if (textarea) {
      textarea.focus();
      textarea.value =
        'The milestone deliverable does not match the agreed specification and requires review.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const submit = canvasElement.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    submit?.click();
  },
};
