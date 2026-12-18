import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, within } from '@storybook/test';
import WatchlistNotesEditor from './WatchlistNotesEditor';
import type { WatchlistEntry } from '@/types';

// WatchlistNotesEditor is purely prop-driven: the watchlist page passes the
// entry and an onSave callback, so stories inject fixture entries directly.

const NOTE_MAX = 1000;

function makeEntry(overrides: Partial<WatchlistEntry> = {}): WatchlistEntry {
  return {
    id: 1,
    scoutWallet: 'GSCOUTEXAMPLEWALLETADDRESS',
    playerId: 'player_001',
    createdAt: 1_767_225_600_000,
    note: '',
    tags: [],
    updatedAt: null,
    ...overrides,
  };
}

const meta: Meta<typeof WatchlistNotesEditor> = {
  title: 'Components/Scout/WatchlistNotesEditor',
  component: WatchlistNotesEditor,
  tags: ['autodocs'],
  args: {
    entry: makeEntry(),
    onSave: async () => {},
  },
};
export default meta;
type Story = StoryObj<typeof WatchlistNotesEditor>;

/** No note or tags yet — shows the empty-state placeholder. */
export const EmptyNote: Story = {
  args: { entry: makeEntry() },
};

/** An existing note with tags, rendered as plain text. */
export const ExistingNote: Story = {
  args: {
    entry: makeEntry({
      note: 'Strong left foot, good positioning in the box. Worth a second look.',
      tags: ['striker', 'u18'],
      updatedAt: 1_767_225_600_000,
    }),
  },
};

/** Editing view with a note close to the 1000-character limit. */
export const NearCharacterLimit: Story = {
  args: {
    entry: makeEntry({ note: 'a'.repeat(NOTE_MAX - 10) }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Edit note & tags' }),
    );
    await expect(canvas.getByText(`${NOTE_MAX - 10}/${NOTE_MAX}`)).toBeVisible();
  },
};

/** Editing view at the character limit — the textarea stops accepting input. */
export const OverLimit: Story = {
  args: {
    entry: makeEntry({ note: 'a'.repeat(NOTE_MAX) }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Edit note & tags' }),
    );
    await expect(canvas.getByText(`${NOTE_MAX}/${NOTE_MAX}`)).toBeVisible();
  },
};

/** Save in flight — the save/clear/cancel buttons are disabled. */
export const Saving: Story = {
  args: {
    entry: makeEntry({ note: 'Pending save' }),
    onSave: () => new Promise<void>(() => {}),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Edit note & tags' }),
    );
    await userEvent.click(await canvas.findByRole('button', { name: 'Save' }));
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
  },
};

/** Save rejected — the error message is shown and editing stays open. */
export const SaveError: Story = {
  args: {
    entry: makeEntry({ note: 'Will fail to save' }),
    onSave: async () => {
      throw new Error('save failed');
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Edit note & tags' }),
    );
    await userEvent.click(await canvas.findByRole('button', { name: 'Save' }));
    await expect(
      await canvas.findByText(
        'Could not save. Check the limits and try again.',
      ),
    ).toBeVisible();
  },
};
