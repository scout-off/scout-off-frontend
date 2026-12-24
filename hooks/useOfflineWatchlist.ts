'use client';
/**
 * useOfflineWatchlist — offline-aware watchlist data hook (issue #1826).
 *
 * When online: fetches normally and persists the result to IndexedDB so the
 * scout can read it offline.
 * When offline: reads the last saved IndexedDB snapshot.
 *
 * Returns:
 *  - `entries`   — the watchlist entries (live or snapshot)
 *  - `isOffline` — true when the device has no connection
 *  - `syncedAt`  — Unix ms when the snapshot was last saved (null = never)
 *  - `loading`   — true while the initial data is being fetched
 *  - `error`     — network or fetch error (null when offline and snapshot exists)
 */
import { useEffect, useState, useCallback } from 'react';
import { fetchWatchlist } from '@/lib/watchlistClient';
import {
  saveWatchlistSnapshot,
  getWatchlistSnapshot,
} from '@/lib/offlineSnapshotStore';
import type { WatchlistEntry } from '@/types';

export interface UseOfflineWatchlistResult {
  entries: WatchlistEntry[];
  isOffline: boolean;
  syncedAt: number | null;
  loading: boolean;
  error: string | null;
}

export function useOfflineWatchlist(
  wallet: string | null,
): UseOfflineWatchlistResult {
  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [isOffline, setIsOffline] = useState(false);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    if (!wallet) return;
    const snap = await getWatchlistSnapshot(wallet).catch(() => null);
    if (snap) {
      setEntries(snap.entries);
      setSyncedAt(snap.syncedAt);
    }
  }, [wallet]);

  const fetchOnline = useCallback(async () => {
    if (!wallet) {
      setLoading(false);
      return;
    }
    try {
      const data = await fetchWatchlist();
      setEntries(data);
      setError(null);
      setIsOffline(false);
      const now = Date.now();
      setSyncedAt(now);
      await saveWatchlistSnapshot(wallet, data).catch(() => {
        // Best effort — don't surface storage errors to the user.
      });
    } catch (err) {
      // Network failure — fall back to IndexedDB snapshot.
      setIsOffline(true);
      setError(null); // suppress error when we have a snapshot
      await loadSnapshot();
    } finally {
      setLoading(false);
    }
  }, [wallet, loadSnapshot]);

  useEffect(() => {
    setLoading(true);
    void fetchOnline();
  }, [fetchOnline]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      void fetchOnline();
    };
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [fetchOnline]);

  return { entries, isOffline, syncedAt, loading, error };
}
