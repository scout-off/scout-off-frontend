import type { Meta, StoryObj } from '@storybook/react';
import { fn } from '@storybook/test';
import PlayerCardSkeleton from './PlayerCardSkeleton';
import PlayerCard from './PlayerCard';
import PlayerProfileSkeleton from './PlayerProfileSkeleton';
import type { Player } from '@/types';

const meta: Meta<typeof PlayerCardSkeleton> = {
  title: 'Components/PlayerCardSkeleton',
  component: PlayerCardSkeleton,
  tags: ['autodocs'],
  parameters: {
    nextjs: {
      appDirectory: true,
      navigation: {
        pathname: '/',
      },
    },
  },
};

export default meta;
type Story = StoryObj<typeof PlayerCardSkeleton>;

// Mirrors the fixture in PlayerCard.stories.tsx so the grid story shows the
// skeleton and the real card at the same size.
const basePlayer = (overrides: Partial<Player>): Player => ({
  id: 'player_001',
  wallet: 'GBKR6LYRKEFYV3MG322FYLED6PLOTEV77KCX6AZSR7V4RV7EJLIWOZJW',
  vitals: {
    name: 'Kwame Asante',
    age: 20,
    position: 'ST',
    region: 'West Africa',
    nationality: 'Ghanaian',
  },
  ipfsHash: '',
  progressLevel: 0,
  milestones: [],
  createdAt: 1_700_000_000,
  archived: false,
  ...overrides,
});

/** A single card skeleton, as rendered while a search result is loading. */
export const SingleCard: Story = {
  render: () => (
    <div className="w-72">
      <PlayerCardSkeleton />
    </div>
  ),
};

/** A grid of skeletons beside a real PlayerCard, matching the scout results grid. */
export const GridBesideRealCard: Story = {
  render: () => (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <PlayerCard
        player={basePlayer({ id: 'player_001' })}
        isWatched={false}
        onToggleWatchlist={fn()}
        milestones={[]}
      />
      <PlayerCardSkeleton />
      <PlayerCardSkeleton />
      <PlayerCardSkeleton />
    </div>
  ),
};

/** The full profile skeleton, shown while a player profile page loads. */
export const ProfileSkeleton: Story = {
  render: () => <PlayerProfileSkeleton />,
};

/**
 * Reduced-motion variant. The app's global `prefers-reduced-motion` rule
 * (app/globals.css) collapses the pulse animation to an instant state change;
 * this story mirrors that by disabling the animation so the static layout can
 * be reviewed without motion.
 */
export const ReducedMotion: Story = {
  render: () => (
    <div className="w-72 [&_*]:!animate-none">
      <PlayerCardSkeleton />
    </div>
  ),
};
