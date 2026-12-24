'use client';

import { useCallback } from 'react';
import useSWR from 'swr';
import { fetchValidatorApprovedPlayerIds } from '@/lib/indexerClient';
import { fetchPlayerProfile } from '@/lib/api';
import type { Player } from '@/types';

interface ApprovedPlayersResult {
  players: Player[];
  truncated: boolean;
}

/**
 * Fetches the distinct player IDs whose `milestone_approved` events were
 * emitted by the given validator using the indexer's server-side aggregate
 * endpoint (no client-side event paging), then fetches the corresponding
 * Player profiles.
 */
interface ApprovedPlayersResult {
  players: Player[];
  truncated: boolean;
}

async function fetchApprovedPlayers(
  validatorAddress: string,
): Promise<ApprovedPlayersResult> {
  const allEvents: IndexedEvent[] = [];
  let cursor: number | undefined;
  let truncated = false;

  // 1. Fetch all milestone_approved events by this validator
  for (let page = 0; page < MAX_PAGES; page++) {
    const { events, nextCursor } = await fetchValidatorEvents(
      validatorAddress,
      {
        type: 'milestone_approved',
        limit: 200,
        before: cursor,
      },
    );

    allEvents.push(...events);
    if (nextCursor === null) break;
    if (page === MAX_PAGES - 1) {
      truncated = true;
    }
    cursor = nextCursor;
  }

  // 2. Deduplicate to unique player IDs
  const playerIds = [
    ...new Set(
      allEvents
        .map((e) => e.playerId)
        .filter((id): id is string => id !== null),
    ),
  ];

  if (playerIds.length === 0) return { players: [], truncated };

  // 2. Fetch player profiles (with individual error tolerance)
  const players: Player[] = [];
  for (const id of playerIds) {
    try {
      const player = await fetchPlayerProfile(id);
      if (player) players.push(player);
    } catch {
      // Skip players whose profiles can't be fetched (removed, network err, etc.)
    }
  }

  return { players, truncated };
}

/**
 * SWR key for the approved players cache.
 */
export function approvedPlayersKey(
  validatorAddress: string | null,
): string | null {
  return validatorAddress ? `approved-players:${validatorAddress}` : null;
}

/**
 * Returns all players whose milestones have been approved by the given
 * validator address.
 *
 * Reads from the indexer's validator-events endpoint, deduplicates to unique
 * player IDs, and fetches the corresponding Player profiles via the backend API.
 */
export function useApprovedPlayers(validatorAddress: string | null) {
  const { data, error, isValidating, mutate } = useSWR<ApprovedPlayersResult>(
    approvedPlayersKey(validatorAddress),
    () => fetchApprovedPlayers(validatorAddress!),
    {
      dedupingInterval: 30_000, // 30 s — data doesn't change rapidly
      revalidateOnFocus: false,
      errorRetryCount: 2,
    },
  );

  const refetch = useCallback(() => {
    if (validatorAddress) void mutate(undefined, { revalidate: true });
  }, [validatorAddress, mutate]);

  return {
    players: data?.players ?? [],
    truncated: data?.truncated ?? false,
    loading: isValidating && !data,
    error: error?.message ?? null,
    refetch,
  };
}
