import type { Meta, StoryObj } from '@storybook/react';
import { useEffect } from 'react';
import PushNotificationToggle from './PushNotificationToggle';
import * as pushNotificationsHook from '../hooks/usePushNotifications';

type PushNotificationsState = ReturnType<typeof pushNotificationsHook.usePushNotifications>;

const baseState: PushNotificationsState = {
  isSupported: true,
  permission: 'default',
  isSubscribed: false,
  isLoading: false,
  error: null,
  subscribe: async () => {},
  unsubscribe: async () => {},
};

const withPushNotifications = (overrides: Partial<PushNotificationsState>) => {
  return (Story: React.ComponentType) => {
    const state = { ...baseState, ...overrides };

    useEffect(() => {
      const original = pushNotificationsHook.usePushNotifications;
      (pushNotificationsHook as { usePushNotifications: typeof original }).usePushNotifications = () => state;
      return () => {
        (pushNotificationsHook as { usePushNotifications: typeof original }).usePushNotifications = original;
      };
    }, []);

    return <Story />;
  };
};

const meta: Meta<typeof PushNotificationToggle> = {
  title: 'Components/PushNotificationToggle',
  component: PushNotificationToggle,
  parameters: {
    layout: 'centered',
  },
  argTypes: {
    className: { control: 'text' },
  },
};

export default meta;

type Story = StoryObj<typeof PushNotificationToggle>;

export const UnsupportedBrowser: Story = {
  decorators: [withPushNotifications({ isSupported: false })],
};

export const PermissionDefaultOff: Story = {
  decorators: [withPushNotifications({ permission: 'default', isSubscribed: false })],
};

export const SubscribedOn: Story = {
  decorators: [withPushNotifications({ permission: 'granted', isSubscribed: true })],
};

export const PermissionDenied: Story = {
  decorators: [withPushNotifications({ permission: 'denied', isSubscribed: false })],
};

export const BusySubscribing: Story = {
  decorators: [withPushNotifications({ permission: 'default', isSubscribed: false, isLoading: true })],
};
