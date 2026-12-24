import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import DisputeEvidenceForm from './DisputeEvidenceForm';

const meta: Meta<typeof DisputeEvidenceForm> = {
  title: 'Player/DisputeEvidenceForm',
  component: DisputeEvidenceForm,
  parameters: {
    layout: 'centered',
  },
  argTypes: {
    onSubmit: { action: 'submitted' },
    onCancel: { action: 'cancelled' },
    isSubmitting: { control: 'boolean' },
    error: { control: 'text' },
    initialEvidence: { control: 'text' },
    initialCid: { control: 'text' },
  },
};

export default meta;

type Story = StoryObj<typeof DisputeEvidenceForm>;

const FAKE_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
const FAKE_WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

export const Empty: Story = {
  args: {
    walletAddress: FAKE_WALLET,
    isSubmitting: false,
  },
};

export const WithTextEvidence: Story = {
  args: {
    walletAddress: FAKE_WALLET,
    initialEvidence:
      'The milestone deliverable was completed and reviewed on 2024-01-15. Attached screenshots and commit history confirm the work.',
    isSubmitting: false,
  },
};

export const WithAttachedFile: Story = {
  args: {
    walletAddress: FAKE_WALLET,
    initialEvidence: 'See attached file for supporting documentation.',
    initialCid: FAKE_CID,
    isSubmitting: false,
  },
};

export const Submitting: Story = {
  args: {
    walletAddress: FAKE_WALLET,
    initialEvidence: 'Submitting evidence to IPFS...',
    initialCid: FAKE_CID,
    isSubmitting: true,
  },
};

export const Error: Story = {
  args: {
    walletAddress: FAKE_WALLET,
    initialEvidence: 'Evidence text that failed to submit.',
    isSubmitting: false,
    error: 'Failed to upload evidence to IPFS. Please try again.',
  },
};

export const InteractionSubmit: Story = {
  args: {
    walletAddress: FAKE_WALLET,
    isSubmitting: false,
  },
  play: async ({ canvasElement, args }) => {
    const { within, userEvent } = await import('@storybook/testing-library');
    const canvas = within(canvasElement);
    const textarea = canvas.getByRole('textbox');
    await userEvent.type(textarea, 'Evidence entered via interaction test');
    const submitButton = canvas.getByRole('button', { name: /submit/i });
    await userEvent.click(submitButton);
    if (args.onSubmit) {
      // onSubmit is wired via action arg; clicking exercises the handler.
    }
  },
};
