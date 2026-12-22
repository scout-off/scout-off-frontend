import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, waitFor, within } from '@storybook/test';
import { SWRConfig } from 'swr';
import NotificationPreferencesPanel from './NotificationPreferencesPanel';
import * as notificationPrefsHook from '../hooks/useNotificationPreferences';
import * as savedSearchHook from '../hooks/useSavedSearchAlertPreferences';

const FAKE_WALLET = 'GAAAAABfakeWalletAddressForStorybookOnly000000000000000000';
const FAKE_CID_1 = 'bafybeigdyrztfakecid0000000000000000000000000000000000000001';
const FAKE_CID_2 = 'bafybeigdyrztfakecid0000000000000000000000000000000000000002';

const basePrefs = {
  emailNotifications: true,
  pushNotifications: false,
  marketingEmails: false,
  securityAlerts: true,
};

const baseSavedSearchPrefs = {
  enabled: true,
  frequency: 'daily' as const,
  savedSearches: [
    { id: FAKE_CID_1, name: 'Fake Saved Search One', enabled: true },
    { id: FAKE_CID_2, name: 'Fake Saved Search Two', enabled: false },
  ],
};

const meta: Meta<typeof NotificationPreferencesPanel> = {
  title: 'Components/NotificationPreferencesPanel',
  component: NotificationPreferencesPanel,
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
  },
  argTypes: {
    walletAddress: {
      control: 'text',
      description: 'Wallet address used to load notification preferences',
    },
    onSave: { action: 'saved' },
  },
  decorators: [
    (Story) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Story />
      </SWRConfig>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof NotificationPreferencesPanel>;

function mockHooks({
  isLoading = false,
  isSaving = false,
  error = null as Error | null,
  prefs = basePrefs,
  savedSearchPrefs = baseSavedSearchPrefs,
} = {}) {
  const useNotificationPreferencesSpy = fn().mockReturnValue({
    preferences: prefs,
    isLoading,
    isSaving,
    error,
    updatePreference: fn(),
    savePreferences: fn(),
  });
  const useSavedSearchAlertPreferencesSpy = fn().mockReturnValue({
    preferences: savedSearchPrefs,
    isLoading: false,
    isSaving: false,
    error: null,
    updatePreference: fn(),
    savePreferences: fn(),
  });
  return {
    useNotificationPreferencesSpy,
    useSavedSearchAlertPreferencesSpy,
  };
}

export const Loading: Story = {
  args: { walletAddress: FAKE_WALLET },
  beforeEach: () => {
    const { useNotificationPreferencesSpy, useSavedSearchAlertPreferencesSpy } =
      mockHooks({ isLoading: true });
    notificationPrefsHook.useNotificationPreferences = useNotificationPreferencesSpy;
    savedSearchHook.useSavedSearchAlertPreferences = useSavedSearchAlertPreferencesSpy;
  },
};

export const LoadedMixedPreferences: Story = {
  name: 'Loaded (mixed on/off preferences)',
  args: { walletAddress: FAKE_WALLET },
  beforeEach: () => {
    const { useNotificationPreferencesSpy, useSavedSearchAlertPreferencesSpy } =
      mockHooks();
    notificationPrefsHook.useNotificationPreferences = useNotificationPreferencesSpy;
    savedSearchHook.useSavedSearchAlertPreferences = useSavedSearchAlertPreferencesSpy;
  },
};

export const Saving: Story = {
  args: { walletAddress: FAKE_WALLET },
  beforeEach: () => {
    const { useNotificationPreferencesSpy, useSavedSearchAlertPreferencesSpy } =
      mockHooks({ isSaving: true });
    notificationPrefsHook.useNotificationPreferences = useNotificationPreferencesSpy;
    savedSearchHook.useSavedSearchAlertPreferences = useSavedSearchAlertPreferencesSpy;
  },
};

export const SaveError: Story = {
  name: 'Save error',
  args: { walletAddress: FAKE_WALLET },
  beforeEach: () => {
    const { useNotificationPreferencesSpy, useSavedSearchAlertPreferencesSpy } =
      mockHooks({ error: new Error('Failed to save notification preferences') });
    notificationPrefsHook.useNotificationPreferences = useNotificationPreferencesSpy;
    savedSearchHook.useSavedSearchAlertPreferences = useSavedSearchAlertPreferencesSpy;
  },
};

export const SavedSearchAlertsPopulated: Story = {
  name: 'Saved-search alert preferences populated',
  args: { walletAddress: FAKE_WALLET },
  beforeEach: () => {
    const { useNotificationPreferencesSpy, useSavedSearchAlertPreferencesSpy } =
      mockHooks();
    notificationPrefsHook.useNotificationPreferences = useNotificationPreferencesSpy;
    savedSearchHook.useSavedSearchAlertPreferences = useSavedSearchAlertPreferencesSpy;
  },
};

export const TogglePreferencePlay: Story = {
  name: 'Toggle preference (play)',
  tags: ['play-fn'],
  args: { walletAddress: FAKE_WALLET },
  beforeEach: () => {
    const { useNotificationPreferencesSpy, useSavedSearchAlertPreferencesSpy } =
      mockHooks();
    notificationPrefsHook.useNotificationPreferences = useNotificationPreferencesSpy;
    savedSearchHook.useSavedSearchAlertPreferences = useSavedSearchAlertPreferencesSpy;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = await canvas.findByRole('switch');
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeInTheDocument());
  },
};
