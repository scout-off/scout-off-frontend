'use client';

import { useCallback, useEffect, useState } from 'react';
import type {
  ContactAccessLogEntry,
  ContactAccessLogPage,
} from '@/lib/contactAccessLog';

export interface UseContactAccessLogResult {
  entries: ContactAccessLogEntry[];
  nextCursor: number | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMore: () => Promise<void>;
  refetch: () => Promise<void>;
}

/**
 * Fetches paginated contact-access-log pages from `GET /api/contact/access-log`
 * for the currently authenticated player (issue #1830).
 */
export function useContactAccessLog(
  playerId: string | null,
  pageSize = 20,
): UseContactAccessLogResult {
  const [entries, setEntries] = useState<ContactAccessLogEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(Boolean(playerId));
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (cursor?: number): Promise<ContactAccessLogPage> => {
      const params = new URLSearchParams({ limit: String(pageSize) });
      if (playerId) params.set('playerId', playerId);
      if (cursor !== undefined) params.set('before', String(cursor));

      const res = await fetch(`/api/contact/access-log?${params.toString()}`, {
        credentials: 'include',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      return (await res.json()) as ContactAccessLogPage;
    },
    [playerId, pageSize],
  );

  const refetch = useCallback(async () => {
    if (!playerId) {
      setEntries([]);
      setNextCursor(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage();
      setEntries(page.entries);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load access log',
      );
    } finally {
      setLoading(false);
    }
  }, [fetchPage, playerId]);

  useEffect(() => {
    let cancelled = false;
    if (!playerId) {
      setEntries([]);
      setNextCursor(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    fetchPage()
      .then((page) => {
        if (cancelled) return;
        setEntries(page.entries);
        setNextCursor(page.nextCursor);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : 'Failed to load access log',
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fetchPage, playerId]);

  const loadMore = useCallback(async () => {
    if (!playerId || nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await fetchPage(nextCursor);
      setEntries((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        const fresh = page.entries.filter((e) => !seen.has(e.id));
        return [...prev, ...fresh];
      });
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load more entries',
      );
    } finally {
      setLoadingMore(false);
    }
  }, [fetchPage, loadingMore, nextCursor, playerId]);

  return {
    entries,
    nextCursor,
    loading,
    loadingMore,
    error,
    loadMore,
    refetch,
  };
}
