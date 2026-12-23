import type { Meta, StoryObj } from '@storybook/react';
import OfflineQueueBanner from './OfflineQueueBanner';
import type { FailedAction } from '@/lib/offlineQueue';

const meta: Meta<typeof OfflineQueueBanner> = {
  title: 'Components/Player/OfflineQueueBanner',
  component: OfflineQueueBanner,
  tags: ['autodocs'],
  args: {
    pendingCount: 0,
    isProcessing: false,
    onRetry: () => {},
    failedActions: [],
    onDiscardFailed: () => {},
    onDiscardAllFailed: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof OfflineQueueBanner>;

function makeFailedAction(overrides: Partial<FailedAction> = {}): FailedAction {
  return {
    id: 'action-1',
    queuedAt: 0,
    retryCount: 3,
    type: 'update_profile',
    payload: {},
    failedAt: 0,
    lastError: 'Network error',
    ...overrides,
  };
}

export const Hidden: Story = {
  args: {
    pendingCount: 0,
    isProcessing: false,
    failedActions: [],
  },
};

export const OneQueuedAction: Story = {
  args: {
    pendingCount: 1,
    isProcessing: false,
  },
};

export const SeveralQueuedActions: Story = {
  args: {
    pendingCount: 4,
    isProcessing: false,
  },
};

export const Syncing: Story = {
  args: {
    pendingCount: 3,
    isProcessing: true,
  },
};

export const SyncFailedWithRetry: Story = {
  args: {
    pendingCount: 2,
    isProcessing: false,
    failedActions: [
      makeFailedAction({ id: 'action-1', type: 'update_profile' }),
      makeFailedAction({ id: 'action-2', type: 'submit_report', retryCount: 5 }),
    ],
  },
};
