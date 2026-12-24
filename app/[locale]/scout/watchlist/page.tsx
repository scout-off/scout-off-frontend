'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import useSWR from 'swr';
import { useRequireWallet } from '@/hooks/useRequireWallet';
import { useWatchlist } from '@/hooks/useWatchlist';
import { useOfflineWatchlist } from '@/hooks/useOfflineWatchlist';
import { getPlayer } from '@/lib/contract';
import PlayerCard from '@/components/PlayerCard';
import PlayerCardSkeleton from '@/components/PlayerCardSkeleton';
import EmptyState from '@/components/ui/EmptyState';
import WatchlistNotesEditor from '@/components/scout/WatchlistNotesEditor';
import DataFreshnessBadge from '@/components/ui/DataFreshnessBadge';
import type { Player, WatchlistEntry } from '@/types';

function watchlistPlayersKey(entries: WatchlistEntry[]): string | null {
  if (entries.length === 0) return null;
  return `watchlist-players:${entries
    .map((e) => e.playerId)
    .sort()
    .join(',')}`;
}

async function fetchWatchlistPlayers(
  entries: WatchlistEntry[],
): Promise<Player[]> {
  const results = await Promise.allSettled(
    entries.map((e) => getPlayer(e.playerId) as Promise<Player | null>),
  );
  const players: Player[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value !== null) {
      players.push(r.value);
    }
  }
  return players;
}

export default function WatchlistPage() {
  const { walletAddress: publicKey } = useRequireWallet();
  const watchlist = useWatchlist(publicKey ?? null);
  const offline = useOfflineWatchlist(publicKey ?? null);
  const t = useTranslations('scout');
  const tNotes = useTranslations('watchlist_notes');
  const [tagFilter, setTagFilter] = useState('');

  // When offline, use the snapshot entries; when online, prefer the live watchlist.
  const effectiveEntries = offline.isOffline
    ? offline.entries
    : watchlist.entries;

  const allTags = Array.from(
    new Set(effectiveEntries.flatMap((e) => e.tags)),
  ).sort();

  const { data: players, isValidating } = useSWR<Player[]>(
    watchlistPlayersKey(effectiveEntries),
    () => fetchWatchlistPlayers(effectiveEntries),
    { revalidateOnFocus: false, dedupingInterval: 5_000 },
  );

  if (!publicKey) return null;

  const loading =
    (!offline.isOffline && watchlist.loading) ||
    (effectiveEntries.length > 0 && isValidating && !players);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-white">
          {t('watchlist.title')}
        </h1>
        <div className="flex items-center gap-3">
          {offline.isOffline && offline.syncedAt && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full border border-yellow-600 bg-yellow-950/30 px-3 py-1 text-xs font-medium text-yellow-400"
            >
              Offline &mdash; last synced{' '}
              {new Date(offline.syncedAt).toLocaleTimeString()}
            </span>
          )}
          {!offline.isOffline && <DataFreshnessBadge />}
          <Link
            href="/scout"
            className="text-sm text-gray-400 hover:text-white transition"
          >
            &larr; {t('back_to_dashboard')}
          </Link>
        </div>
      </div>

      {allTags.length > 0 && (
        <label className="flex items-center gap-2 text-sm text-gray-400">
          {tNotes('filter_label')}
          <select
            data-testid="watchlist-tag-filter"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="rounded bg-gray-800 p-1 text-white"
          >
            <option value="">{tNotes('filter_all')}</option>
            {allTags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {Array.from({ length: 3 }).map((_, i) => (
            <PlayerCardSkeleton key={i} />
          ))}
        </div>
      ) : effectiveEntries.length === 0 ? (
        <EmptyState
          title={t('watchlist.empty_title')}
          description={t('watchlist.empty_description')}
        />
      ) : (
        <div
          data-testid="watchlist-grid"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6"
        >
          {(players ?? []).map((player) => {
            const entry = effectiveEntries.find(
              (e) => e.playerId === player.id,
            );
            if (tagFilter && !entry?.tags.includes(tagFilter)) return null;
            return (
              <div key={player.id} className="flex flex-col gap-2">
                <PlayerCard
                  player={player}
                  isWatched
                  // Disable watchlist mutations while offline (issue #1826 v1: read-only offline)
                  onToggleWatchlist={
                    !offline.isOffline
                      ? () => entry && watchlist.remove(entry)
                      : undefined
                  }
                />
                {entry && !offline.isOffline && (
                  <WatchlistNotesEditor
                    key={`${entry.id}:${entry.updatedAt ?? 0}`}
                    entry={entry}
                    onSave={watchlist.updateNotes}
                  />
                )}
                {entry && offline.isOffline && (
                  <p className="text-xs text-gray-500 px-1">
                    Notes editing is unavailable while offline.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
