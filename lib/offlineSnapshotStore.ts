/**
 * Offline snapshot store — IndexedDB-backed, keyed by wallet address.
 *
 * Stores normalized snapshots of the scout's watchlist and recently viewed
 * profiles so they can be rendered without a network connection (issue #1826).
 *
 * Design points:
 *  - Keyed by `wallet` so data from multiple accounts on the same device is
 *    never mixed. Snapshots are cleared on logout/session-expired events.
 *  - Private data is stored in IndexedDB, NOT in Cache Storage, because HTTP
 *    responses for these endpoints are `private, no-store` (see
 *    lib/pwaCacheConfig.ts) and must not be shared across accounts.
 *  - Contact-vault responses are NEVER stored here.
 *  - `syncedAt` is recorded so the UI can show a "last synced" badge.
 */

import type { WatchlistEntry, RecentlyViewedEntry, Player } from '@/types';

const DB_NAME = 'scoutoff-offline-snapshots';
const DB_VERSION = 1;

const WATCHLIST_STORE = 'watchlist_snapshots';
const RECENTLY_VIEWED_STORE = 'recently_viewed_snapshots';
const PLAYER_PROFILE_STORE = 'player_profile_snapshots';

export interface WatchlistSnapshot {
  wallet: string;
  entries: WatchlistEntry[];
  syncedAt: number; // Unix ms
}

export interface RecentlyViewedSnapshot {
  wallet: string;
  entries: RecentlyViewedEntry[];
  syncedAt: number; // Unix ms
}

export interface PlayerProfileSnapshot {
  /** `${wallet}:${playerId}` composite key */
  key: string;
  wallet: string;
  playerId: string;
  player: Player;
  syncedAt: number; // Unix ms
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WATCHLIST_STORE)) {
        db.createObjectStore(WATCHLIST_STORE, { keyPath: 'wallet' });
      }
      if (!db.objectStoreNames.contains(RECENTLY_VIEWED_STORE)) {
        db.createObjectStore(RECENTLY_VIEWED_STORE, { keyPath: 'wallet' });
      }
      if (!db.objectStoreNames.contains(PLAYER_PROFILE_STORE)) {
        const store = db.createObjectStore(PLAYER_PROFILE_STORE, {
          keyPath: 'key',
        });
        store.createIndex('wallet', 'wallet', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

async function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = openDb();
  return dbPromise;
}

// ── Watchlist ─────────────────────────────────────────────────────────────────

export async function saveWatchlistSnapshot(
  wallet: string,
  entries: WatchlistEntry[],
): Promise<void> {
  const db = await getDb();
  const snapshot: WatchlistSnapshot = { wallet, entries, syncedAt: Date.now() };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(WATCHLIST_STORE, 'readwrite');
    tx.objectStore(WATCHLIST_STORE).put(snapshot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getWatchlistSnapshot(
  wallet: string,
): Promise<WatchlistSnapshot | null> {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WATCHLIST_STORE, 'readonly');
    const req = tx.objectStore(WATCHLIST_STORE).get(wallet);
    req.onsuccess = () => resolve((req.result as WatchlistSnapshot) ?? null);
    req.onerror = () => reject(req.error);
  });
}

// ── Recently Viewed ───────────────────────────────────────────────────────────

export async function saveRecentlyViewedSnapshot(
  wallet: string,
  entries: RecentlyViewedEntry[],
): Promise<void> {
  const db = await getDb();
  const snapshot: RecentlyViewedSnapshot = {
    wallet,
    entries,
    syncedAt: Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(RECENTLY_VIEWED_STORE, 'readwrite');
    tx.objectStore(RECENTLY_VIEWED_STORE).put(snapshot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getRecentlyViewedSnapshot(
  wallet: string,
): Promise<RecentlyViewedSnapshot | null> {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(RECENTLY_VIEWED_STORE, 'readonly');
    const req = tx.objectStore(RECENTLY_VIEWED_STORE).get(wallet);
    req.onsuccess = () =>
      resolve((req.result as RecentlyViewedSnapshot) ?? null);
    req.onerror = () => reject(req.error);
  });
}

// ── Player Profiles ───────────────────────────────────────────────────────────

export async function savePlayerProfileSnapshot(
  wallet: string,
  player: Player,
): Promise<void> {
  const db = await getDb();
  const snapshot: PlayerProfileSnapshot = {
    key: `${wallet}:${player.id}`,
    wallet,
    playerId: player.id,
    player,
    syncedAt: Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PLAYER_PROFILE_STORE, 'readwrite');
    tx.objectStore(PLAYER_PROFILE_STORE).put(snapshot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPlayerProfileSnapshot(
  wallet: string,
  playerId: string,
): Promise<PlayerProfileSnapshot | null> {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PLAYER_PROFILE_STORE, 'readonly');
    const req = tx.objectStore(PLAYER_PROFILE_STORE).get(`${wallet}:${playerId}`);
    req.onsuccess = () =>
      resolve((req.result as PlayerProfileSnapshot) ?? null);
    req.onerror = () => reject(req.error);
  });
}

// ── Clearing ──────────────────────────────────────────────────────────────────

/**
 * Removes all offline snapshots for a given wallet.
 * Call on logout, "logout all", and session-expired events to prevent
 * cross-account data leakage on shared devices (issue #1826).
 */
export async function clearOfflineSnapshots(wallet: string): Promise<void> {
  const db = await getDb();

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [WATCHLIST_STORE, RECENTLY_VIEWED_STORE, PLAYER_PROFILE_STORE],
      'readwrite',
    );
    tx.objectStore(WATCHLIST_STORE).delete(wallet);
    tx.objectStore(RECENTLY_VIEWED_STORE).delete(wallet);

    // Delete all player profiles for this wallet via the index.
    const profileStore = tx.objectStore(PLAYER_PROFILE_STORE);
    const index = profileStore.index('wallet');
    const cursor = index.openCursor(IDBKeyRange.only(wallet));
    cursor.onsuccess = () => {
      if (cursor.result) {
        cursor.result.delete();
        cursor.result.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Removes ALL offline snapshots for every wallet (e.g., "logout all devices").
 */
export async function clearAllOfflineSnapshots(): Promise<void> {
  const db = await getDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [WATCHLIST_STORE, RECENTLY_VIEWED_STORE, PLAYER_PROFILE_STORE],
      'readwrite',
    );
    tx.objectStore(WATCHLIST_STORE).clear();
    tx.objectStore(RECENTLY_VIEWED_STORE).clear();
    tx.objectStore(PLAYER_PROFILE_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
