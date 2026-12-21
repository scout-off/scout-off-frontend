import type { Meta, StoryObj } from '@storybook/react';
import IPFSMediaGallery from './IPFSMediaGallery';

/**
 * IPFSMediaGallery fetches `/api/media/denylist` and `/api/media/renditions`
 * on mount. In Storybook those requests have no backend, so the component
 * falls back to its defaults (nothing denylisted, no HLS renditions) and
 * renders the original media through the `/api/media/<cid>` proxy.
 */
const meta: Meta<typeof IPFSMediaGallery> = {
  title: 'Components/Player/IPFSMediaGallery',
  component: IPFSMediaGallery,
  tags: ['autodocs'],
  args: {
    cids: [],
  },
};

export default meta;
type Story = StoryObj<typeof IPFSMediaGallery>;

/** A single image item. */
export const SingleImage: Story = {
  args: {
    cids: ['QmSingleImageFixtureCid'],
  },
};

/** One image alongside one video item. */
export const ImageAndVideo: Story = {
  args: {
    cids: ['QmImageFixtureCid', 'QmVideoFixtureCid.mp4'],
  },
};

/**
 * Gateway failure fallback: the media proxy cannot resolve these CIDs, so
 * the browser shows its broken-media state for each item.
 */
export const GatewayFailureFallback: Story = {
  args: {
    cids: ['QmUnreachableImageCid', 'QmUnreachableVideoCid.mp4'],
  },
};

/** Empty gallery: the component renders nothing. */
export const Empty: Story = {
  args: {
    cids: [],
  },
};

/** Many items, exercising the responsive 1/2/3-column grid. */
export const ManyItems: Story = {
  args: {
    cids: Array.from({ length: 9 }, (_, i) =>
      i % 3 === 2 ? `QmManyItemFixtureCid${i}.mp4` : `QmManyItemFixtureCid${i}`,
    ),
  },
};

/** With a playerId, each item also renders the per-item Report control. */
export const WithReportControl: Story = {
  args: {
    cids: ['QmReportableImageCid', 'QmReportableVideoCid.mp4'],
    playerId: 'story-player',
  },
};
