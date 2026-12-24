import type { Meta, StoryObj } from '@storybook/react';
import { fn, within, userEvent } from '@storybook/test';
import { SWRConfig } from 'swr';
import SavedSearchesMenu from './SavedSearchesMenu';
import { savedSearchNewCountKey } from '@/hooks/useSavedSearches';
import type { SavedSearch } from '@/types';

// SavedSearchesMenu is prop-driven, but each row's "N new" badge reads its
// count through useSavedSearchNewCount (SWR). Seeding the SWR cache with the
// exact key the hook builds keeps the stories deterministic and offline.
function makeSearches(count: number): SavedSearch[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    scoutWallet: 'GSCOUTEXAMPLEWALLETADDRESS',
    name: `Saved search ${i + 1}`,
    filter: { region: 'Europe', position: 'Striker', minLevel: 1 },
    createdAt: 1_767_225_600_000 + i * 86_400_000,
    lastViewedAt: 1_767_225_600_000 + i * 86_400_000,
  }));
}

function withNewCounts(searches: SavedSearch[], counts: number[]) {
  const fallback: Record<string, number> = {};
  searches.forEach((s, i) => {
    fallback[savedSearchNewCountKey(s.filter, s.lastViewedAt)] = counts[i] ?? 0;
  });
  function Decorator(Story: React.ComponentType) {
    return (
      <SWRConfig
        value={{ provider: () => new Map(), isPaused: () => true, fallback }}
      >
        <Story />
      </SWRConfig>
    );
  }
  return Decorator;
}

const meta: Meta<typeof SavedSearchesMenu> = {
  title: 'Components/Scout/SavedSearchesMenu',
  component: SavedSearchesMenu,
  tags: ['autodocs'],
  args: { onApply: fn(), onRename: fn(), onRemove: fn() },
};
export default meta;
type Story = StoryObj<typeof SavedSearchesMenu>;

/** The component renders nothing when there are no saved searches. */
export const Empty: Story = {
  args: { searches: [] },
};

export const SeveralSearches: Story = {
  args: { searches: makeSearches(3) },
  decorators: [withNewCounts(makeSearches(3), [3, 0, 12])],
};

/** Clicking "Rename" swaps the row for an inline input with Save/Cancel. */
export const Renaming: Story = {
  args: { searches: makeSearches(2) },
  decorators: [withNewCounts(makeSearches(2), [0, 0])],
  play: async ({ canvasElement }) => {
    const { within, userEvent } = await import('@storybook/test');
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getAllByRole('button', { name: 'Rename' })[0]);
  },
};

/** Clicking "Remove" calls onRemove with the search. */
export const Deleting: Story = {
  args: { searches: makeSearches(2) },
  decorators: [withNewCounts(makeSearches(2), [0, 0])],
  play: async ({ canvasElement }) => {
    const { within, userEvent } = await import('@storybook/test');
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getAllByRole('button', { name: 'Remove' })[0]);
  },
};

/**
 * SavedSearchesMenu has no loading or error state of its own: while the
 * dashboard's saved-search hook is loading or errored it passes an empty
 * list, so the menu renders nothing.
 */
export const Loading: Story = {
  args: { searches: [] },
};

export const Error: Story = {
  args: { searches: [] },
};
