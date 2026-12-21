import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from '@storybook/test';
import ScoutProfileCard from './ScoutProfileCard';

const meta: Meta<typeof ScoutProfileCard> = {
  title: 'Scout/ScoutProfileCard',
  component: ScoutProfileCard,
  tags: ['autodocs'],
  parameters: { layout: 'centered' },
  argTypes: {
    displayName: { control: 'text' },
    organisation: { control: 'text' },
    walletAddress: { control: 'text' },
    subscriptionStatus: {
      control: 'select',
      options: ['active', 'none', 'expired'],
    },
    expiryDate: { control: 'text' },
  },
};

export default meta;
type Story = StoryObj<typeof ScoutProfileCard>;

const baseArgs = {
  displayName: 'Ada Scout',
  organisation: 'Example Scouting Org',
  walletAddress: 'GAAAAAAAACGC6',
  subscriptionStatus: 'active' as const,
  expiryDate: '2030-01-01',
};

export const ActiveSubscription: Story = {
  name: 'Active subscription with expiry date',
  args: {
    ...baseArgs,
    subscriptionStatus: 'active',
    expiryDate: '2030-01-01',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Ada Scout')).toBeInTheDocument();
    await expect(canvas.getByText('Example Scouting Org')).toBeInTheDocument();
  },
};

export const NoSubscription: Story = {
  name: 'No subscription',
  args: {
    ...baseArgs,
    subscriptionStatus: 'none',
    expiryDate: undefined,
  },
};

export const ExpiredSubscription: Story = {
  name: 'Expired subscription',
  args: {
    ...baseArgs,
    subscriptionStatus: 'expired',
    expiryDate: '2020-01-01',
  },
};

export const LongOrganisationMissingDisplayName: Story = {
  name: 'Long organisation name / missing display name',
  args: {
    ...baseArgs,
    displayName: undefined,
    organisation:
      'The Extremely Long Named International Federation of Independent Scouting Organisations and Partners',
    subscriptionStatus: 'active',
    expiryDate: '2030-01-01',
  },
};
