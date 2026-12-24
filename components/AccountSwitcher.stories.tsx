import type { Meta, StoryObj } from '@storybook/react';
import { within, userEvent } from '@storybook/testing-library';
import AccountSwitcher from './AccountSwitcher';

const meta: Meta<typeof AccountSwitcher> = {
  title: 'Components/AccountSwitcher',
  component: AccountSwitcher,
  parameters: {
    layout: 'centered',
  },
  argTypes: {
    accounts: {
      control: 'object',
      description: 'List of remembered accounts available to switch between',
    },
    activeAddress: {
      control: 'text',
      description: 'Currently active wallet address',
    },
    onSwitch: {
      action: 'switched',
      description: 'Called when the user selects a different account',
    },
  },
};

export default meta;

type Story = StoryObj<typeof AccountSwitcher>;

const FAKE_ADDRESS_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const FAKE_ADDRESS_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB222';
const FAKE_ADDRESS_C = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC333';

const singleAccount = [
  {
    address: FAKE_ADDRESS_A,
    label: 'Primary wallet',
  },
];

const multipleAccounts = [
  {
    address: FAKE_ADDRESS_A,
    label: 'Primary wallet',
  },
  {
    address: FAKE_ADDRESS_B,
    label: 'Treasury wallet',
  },
  {
    address: FAKE_ADDRESS_C,
    label: 'Operations wallet',
  },
];

export const SingleRememberedAccount: Story = {
  args: {
    accounts: singleAccount,
    activeAddress: FAKE_ADDRESS_A,
  },
};

export const MultipleRememberedAccounts: Story = {
  args: {
    accounts: multipleAccounts,
    activeAddress: FAKE_ADDRESS_B,
  },
};

export const OpenMenu: Story = {
  args: {
    accounts: multipleAccounts,
    activeAddress: FAKE_ADDRESS_A,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = await canvas.findByRole('button');
    await userEvent.click(trigger);
  },
};

export const LongOrUnknownWalletLabels: Story = {
  args: {
    accounts: [
      {
        address: FAKE_ADDRESS_A,
        label: 'A very long wallet label that should be truncated by TruncatedAddress',
      },
      {
        address: FAKE_ADDRESS_B,
        label: '',
      },
    ],
    activeAddress: FAKE_ADDRESS_A,
  },
};
