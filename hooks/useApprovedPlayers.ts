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
async function fetchApprovedPlayers(
  validatorAddress: string,
): Promise<ApprovedPlayersResult> {
  // 1. Ask the indexer for the distinct approved player IDs (server-side)
  const { playerIds, truncated } =
    await fetchValidatorApprovedPlayerIds(validatorAddress);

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
    if (validatorAddress) mutate(undefined, { revalidate: true });
  }, [validatorAddress, mutate]);

  return {
    players: data?.players ?? [],
    truncated: data?.truncated ?? false,
    loading: isValidating && !data,
    error: error?.message ?? null,
    refetch,
  };
}
