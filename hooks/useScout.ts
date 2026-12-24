'use client';
import { useState, useCallback, useRef } from 'react';
import useSWR from 'swr';
import { searchPlayersByName, SearchRateLimitedError } from '@/lib/api';
import {
  useInfinitePlayers,
  scoutSearchKey,
  invalidateScoutSearch,
} from './useInfinitePlayers';
import type { Player, PlayerFilter } from '@/types';

// Re-exported for existing consumers (useSavedSearches) — the key helpers
// moved into useInfinitePlayers when discovery became cursor-paginated
// (issue #1298) but keep their original name and format.
export { scoutSearchKey, invalidateScoutSearch };

type ScoutMode =
  | { kind: 'idle' }
  | { kind: 'name'; name: string; filter: PlayerFilter | null }
  | { kind: 'filter'; filter: PlayerFilter };

/**
 * Scout discovery (issue #1298, consolidated server-side in issue #1832).
 *
 * Both name search and structured filtering now query the indexer's single
 * server-side `GET /players` implementation (with normalized, diacritic-
 * insensitive ranking):
 *  - name search -> `/api/players/search` (rate-limited thin proxy to indexer
 *    `GET /players?q=...` preserving active structured filters, with no
 *    duplicate client-side fuzzy re-filtering);
 *  - filter search -> `useInfinitePlayers` (cursor-paginated `GET /players`).
 */
export function useScout() {
  const [mode, setMode] = useState<ScoutMode>({ kind: 'idle' });
  // Last filter search, applied alongside name search and restored when cleared.
  const lastFilter = useRef<PlayerFilter | null>(null);

  const activeNameFilter = mode.kind === 'name' ? mode.filter : null;
  const nameKey =
    mode.kind === 'name'
      ? `scout:name:${mode.name}:${activeNameFilter?.region ?? ''}:${activeNameFilter?.position ?? ''}:${activeNameFilter?.minLevel ?? 0}`
      : null;

  const {
    data: nameResults,
    error: nameError,
    isValidating: nameValidating,
    mutate: nameMutate,
  } = useSWR<Player[]>(
    nameKey,
    async () => {
      if (mode.kind !== 'name') return [];
      const hasStructuredFilter = Boolean(
        mode.filter &&
        (mode.filter.region ||
          mode.filter.position ||
          (mode.filter.minLevel ?? 0) > 0),
      );
      const results = hasStructuredFilter
        ? await searchPlayersByName(mode.name, mode.filter!)
        : await searchPlayersByName(mode.name);
      // Ranking and matching happen server-side; only drop archived profiles.
      return results.filter((p) => !p.archived);
    },
    {
      dedupingInterval: 60_000,
      revalidateOnFocus: false,
      errorRetryCount: 2,
    },
  );

  const infinite = useInfinitePlayers(
    mode.kind === 'filter' ? mode.filter : null,
  );

  const isFilterMode = mode.kind === 'filter';
  const players = isFilterMode ? infinite.players : (nameResults ?? []);

  /** Stable identity of the current search — changes only when the user starts a different search, not when a page is appended. */
  const searchId =
    mode.kind === 'idle'
      ? null
      : mode.kind === 'name'
        ? `scout:name:${mode.name}`
        : scoutSearchKey(mode.filter);

  /** Trigger a filter search with the given filter (indexer-backed, paginated). */
  const search = useCallback((filter: PlayerFilter) => {
    lastFilter.current = filter;
    setMode({ kind: 'filter', filter });
  }, []);

  /**
   * Search by player name. Combines the query with any active structured
   * filters so name search and filter form results stay consistent. An empty
   * name clears the name search and restores the last filter search.
   */
  const searchByName = useCallback((name: string) => {
    if (!name.trim()) {
      setMode((prev) => {
        if (prev.kind !== 'name') return prev;
        return lastFilter.current
          ? { kind: 'filter', filter: lastFilter.current }
          : { kind: 'idle' };
      });
      return;
    }
    setMode({ kind: 'name', name, filter: lastFilter.current });
  }, []);

  const refetch = useCallback((): Promise<void> => {
    return isFilterMode ? infinite.refetch() : (nameMutate() as Promise<void>);
  }, [isFilterMode, infinite.refetch, nameMutate]);

  return {
    players,
    total: isFilterMode ? infinite.total : players.length,
    loading: isFilterMode ? infinite.loading : nameValidating,
    error: isFilterMode ? infinite.error : (nameError?.message ?? null),
    isRateLimited: nameError instanceof SearchRateLimitedError,
    retryAfterSec:
      nameError instanceof SearchRateLimitedError
        ? nameError.retryAfterSec
        : null,
    hasNextPage: isFilterMode && infinite.hasNextPage,
    loadMore: infinite.loadMore,
    searchId,
    search,
    searchByName,
    refetch,
  };
}
