import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, waitFor, within } from '@storybook/test';
import ContactDetailsPanel from './ContactDetailsPanel';

const meta: Meta<typeof ContactDetailsPanel> = {
  title: 'Player/ContactDetailsPanel',
  component: ContactDetailsPanel,
  tags: ['autodocs'],
  args: {
    onSave: fn(),
    onCancel: fn(),
  },
  argTypes: {
    initialEmail: { control: 'text' },
    initialPhone: { control: 'text' },
    initialHandle: { control: 'text' },
    isSaving: { control: 'boolean' },
    error: { control: 'text' },
    onSave: { action: 'saved' },
    onCancel: { action: 'cancelled' },
  },
  parameters: { layout: 'centered' },
};

export default meta;
type Story = StoryObj<typeof ContactDetailsPanel>;

export const Empty: Story = {
  args: {
    initialEmail: '',
    initialPhone: '',
    initialHandle: '',
  },
};

export const Filled: Story = {
  args: {
    initialEmail: 'player@example.com',
    initialPhone: '+1 555 0100',
    initialHandle: 'player_handle',
  },
};

export const EditingWithValidationErrors: Story = {
  name: 'Editing with validation errors',
  args: {
    initialEmail: 'not-an-email',
    initialPhone: '+1 555 0100',
    initialHandle: 'player_handle',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const emailInput = await canvas.findByLabelText(/email/i);
    await userEvent.clear(emailInput);
    await userEvent.type(emailInput, 'invalid-email');
    const submit = canvas.getByRole('button', { name: /save/i });
    await userEvent.click(submit);
    await waitFor(() =>
      expect(canvas.getByText(/valid email/i)).toBeInTheDocument(),
    );
  },
};

export const SavingToVault: Story = {
  name: 'Saving to the contact vault',
  args: {
    initialEmail: 'player@example.com',
    initialPhone: '+1 555 0100',
    initialHandle: 'player_handle',
    isSaving: true,
  },
};

export const VaultError: Story = {
  name: 'Vault error',
  args: {
    initialEmail: 'player@example.com',
    initialPhone: '+1 555 0100',
    initialHandle: 'player_handle',
    error: 'Unable to save contact details to the vault. Please try again.',
  },
};
