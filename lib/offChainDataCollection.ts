/**
 * offChainDataCollection — the single source of truth for "what off-chain
 * data does this platform hold for a given wallet". Both the GDPR-style data
 * *export* and the (separately-tracked) data *deletion* cascade consume these
 * functions so the two features can never drift apart about what exists for a
 * user: when a new store is added here, both export and deletion pick it up.
 *
 * In scope (wallet-keyed, server-persisted):
 *   - watchlistStore
 *   - savedSearchStore
 *   - notificationPreferencesStore
 *   - notificationReadStore
 *   - milestoneDisputeStore
 *   - chunkedUploadStore (sessions tagged with the owner wallet)
 *   - recentlyViewedStore
 *   - sessionStore (revoked, then deleted, on deletion)
 *   - milestoneEndorsementStore
 *   - uploadTrackingStore (exported; wallet anonymized on deletion)
 *
 * Every lib/*Store.ts must be classified in WALLET_DATA_STORES or
 * EXEMPT_STORES below — __tests__/lib/offChainDataCollection.test.ts fails
 * when a new store is added without being classified.
 *
 * Deliberately excluded, with reasons surfaced in the payload's `excluded`
 * section:
 *   - contactDetailsCache: never persisted server-side by design (see
 *     docs/contact-details-privacy.md) — it's an in-memory, 15-minute-TTL
 *     SWR cache that only ever exists in a scout's own browser tab, so
 *     there is nothing for a server route to export or delete. It's still
 *     explicitly purged as part of the deletion *request* itself, just
 *     client-side: DataDeletionModal calls
 *     lib/contactDetailsCache.ts's purgeAllContactDetails() on success,
 *     the same immediate wipe wallet-disconnect already triggers.
 *   - onboardingSyncStore: browser IndexedDB only, so no server route can
 *     read it; DataDeletionModal purges it client-side on success.
 *   - messaging (lib/messaging/* + the external chat service): message
 *     history lives in a separate Node chat service behind its own API, not
 *     in this repo's stores. It is documented as excluded so the registry
 *     can be extended to cover it later without touching export/deletion.
 *
 * deleteUserData additionally anonymizes (does not delete) admin audit log
 * rows that reference the wallet — see AdminAuditStore.anonymizeWallet's
 * doc comment for why that record must be retained.
 */

import { WatchlistStore } from './watchlistStore';
import { SavedSearchStore } from './savedSearchStore';
import {
  SavedSearchAlertStore,
  type SavedSearchAlert,
} from './savedSearchAlertStore';
import { NotificationPreferencesStore } from './notificationPreferencesStore';
import { NotificationReadStore } from './notificationReadStore';
import { MilestoneDisputeStore } from './milestoneDisputeStore';
import { AdminAuditStore } from './adminAuditStore';
import { RecentlyViewedStore } from './recentlyViewedStore';
import { SessionStore, type SessionRow } from './sessionStore';
import { MilestoneEndorsementStore } from './milestoneEndorsementStore';
import { UploadTrackingStore, type TrackedUpload } from './uploadTrackingStore';
import {
  deleteBackendUserData,
  fetchBackendUserData,
  isBackendUserDataConfigured,
  type BackendUserData,
} from './backendUserData';
import {
  listSessionsForWallet,
  clearSessionsForWallet,
} from './chunkedUploadStore';
import type {
  WatchlistEntry,
  SavedSearch,
  NotificationPreferences,
  SavedSearchAlertPreferences,
  MilestoneDispute,
  MilestoneEndorsement,
  RecentlyViewedEntry,
} from '@/types';
import { getExplorerAccountUrl } from './network';
import {
  collectOnChainData,
  type OnChainSection,
} from './onChainDataCollection';
import {
  contactAccessLogFromOnChainEvents,
  type ContactAccessLogExportEntry,
} from './contactAccessLog';

const SCHEMA_VERSION = 3;

/**
 * lib/*Store.ts modules holding wallet-keyed data that collectUserData
 * exports and deleteUserData deletes or anonymizes.
 */
export const WALLET_DATA_STORES = [
  'watchlistStore',
  'savedSearchStore',
  'savedSearchAlertStore',
  'notificationPreferencesStore',
  'notificationReadStore',
  'milestoneDisputeStore',
  'chunkedUploadStore',
  'recentlyViewedStore',
  'sessionStore',
  'milestoneEndorsementStore',
  'uploadTrackingStore',
  'adminAuditStore',
] as const;

/** lib/*Store.ts modules deliberately not covered, with the reason. */
export const EXEMPT_STORES: Record<string, string> = {
  onboardingSyncStore:
    'Browser IndexedDB only (one pending registration per wallet); purged client-side by DataDeletionModal.',
  uploadResumeStore:
    'Browser localStorage only; holds upload session ids, not wallet data.',
  offlineSnapshotStore:
    'Browser IndexedDB only (offline watchlist/profile snapshots); never stored server-side.',
  bulkImportStore:
    'Browser IndexedDB progress for academy bulk imports; not wallet-keyed.',
  chunkedUploadChunkStore:
    'Chunk bytes keyed by upload session id; removed with the chunkedUploadStore sessions.',
  supersededMediaStore: 'CIDs pending unpin; not wallet-keyed.',
  fraudFlagsStore: 'Aggregate fraud-evaluation runs; not wallet-keyed.',
  fraudFlagDismissalStore:
    'Admin anti-abuse decisions retained for platform integrity, like the admin audit log.',
  fraudThrottleStore:
    'Admin anti-abuse throttles retained for platform integrity, like the admin audit log.',
  reconciliationHistoryStore:
    'Admin audit-log reconciliation results; not wallet-keyed.',
  referralStore:
    'Referral codes are auto-pruned by the retention policy documented in lib/referralStore.ts.',
  mediaModerationStore:
    'Reports are keyed by CID with a hashed, non-reversible reporter identity; not wallet-keyed.',
  contactVaultStore:
    'Sealed (encrypted) contact blobs keyed by player id. Not yet covered by export/deletion — needs a follow-up to delete by owner wallet.',
  migrationStore:
    'Wallet-migration requests (fromWallet/toWallet). Not yet covered by export/deletion — needs a follow-up.',
  sep10NonceStore:
    'SHA-256 hashes of consumed SEP-10 challenge XDRs plus an expiry (replay protection); no wallet column, and rows expire within minutes.',
};
// Redis rate-limit keys (lib/rateLimit.ts) are ephemeral, TTL-bound counters
// and are intentionally not exported or deleted.

export interface ActiveUploadSummary {
  sessionId: string;
  filename: string;
  fileType: string;
  fileSize: number;
  totalChunks: number;
  receivedChunks: number;
  createdAt: number;
}

export interface ExcludedSection {
  name: string;
  reason: string;
}

export interface CollectedUserData {
  /** Schema version — bump when adding/removing sections. */
  schemaVersion: number;
  /** The wallet this export covers. */
  wallet: string;
  /** ISO 8601 timestamp of when this export was generated. */
  exportedAt: string;
  /** Per-store off-chain records referencing this wallet. */
  sections: {
    watchlist: WatchlistEntry[];
    savedSearches: SavedSearch[];
    savedSearchAlerts: SavedSearchAlert[];
    savedSearchAlertPreferences: SavedSearchAlertPreferences;
    notificationPreferences: NotificationPreferences;
    notificationReadIds: number[];
    milestoneDisputes: MilestoneDispute[];
    activeUploadSessions: ActiveUploadSummary[];
    recentlyViewed: RecentlyViewedEntry[];
    sessions: SessionRow[];
    milestoneEndorsements: MilestoneEndorsement[];
    trackedUploads: TrackedUpload[];
    /** Scouts who unlocked this player's contact details (issue #1830). */
    contactAccessLog: ContactAccessLogExportEntry[];
    /**
     * Express backend records; absent when that service isn't configured,
     * null when fetching them failed (see the collectionErrors exclusion).
     */
    backend?: BackendUserData | null;
  };
  /**
   * Best-effort, read-only snapshot of the wallet's public on-chain data
   * (player record, milestones, subscription, indexed events) — issue #1715.
   * Parts that could not be fetched carry `status: 'unavailable'`.
   */
  onChain: OnChainSection;
  /**
   * On-chain data is immutable and lives on the Stellar network, so it is
   * outside the off-chain sections and can never be deleted. This explains
   * where to verify it.
   */
  onChainExcluded: {
    explanation: string;
    explorerUrl: string;
  };
  /** Data we intentionally did not collect, and why. */
  excluded: ExcludedSection[];
}

function explorerUrlFor(wallet: string): string {
  return getExplorerAccountUrl(wallet);
}

/**
 * Compiles every off-chain record referencing `wallet` across the in-scope
 * stores. Each section is collected independently so a failure in one store
 * surfaces as an `error` marker rather than aborting the whole export.
 */
export async function collectUserData(
  wallet: string,
): Promise<CollectedUserData> {
  const sections: CollectedUserData['sections'] = {
    watchlist: [],
    savedSearches: [],
    savedSearchAlerts: [],
    savedSearchAlertPreferences: { enabled: true, delivery: 'instant' },
    notificationPreferences: { milestoneApprovals: true, contactUnlocks: true },
    notificationReadIds: [],
    milestoneDisputes: [],
    activeUploadSessions: [],
    recentlyViewed: [],
    sessions: [],
    milestoneEndorsements: [],
    trackedUploads: [],
    contactAccessLog: [],
  };

  const errors: string[] = [];

  try {
    sections.watchlist = WatchlistStore.getInstance().list(wallet);
  } catch (err) {
    errors.push(
      `watchlist: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    sections.savedSearches = SavedSearchStore.getInstance().list(wallet);
  } catch (err) {
    errors.push(
      `savedSearches: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    sections.notificationPreferences =
      NotificationPreferencesStore.getInstance().get(wallet);
  } catch (err) {
    errors.push(
      `notificationPreferences: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    sections.notificationReadIds =
      NotificationReadStore.getInstance().getReadIds(wallet);
  } catch (err) {
    errors.push(
      `notificationReadIds: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    sections.milestoneDisputes =
      MilestoneDisputeStore.getInstance().listForWallet(wallet);
  } catch (err) {
    errors.push(
      `milestoneDisputes: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    sections.activeUploadSessions = await listSessionsForWallet(wallet);
  } catch (err) {
    errors.push(
      `activeUploadSessions: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const syncSections: [keyof typeof sections, () => unknown][] = [
    [
      'savedSearchAlerts',
      () => SavedSearchAlertStore.getInstance().listForWallet(wallet),
    ],
    [
      'savedSearchAlertPreferences',
      () =>
        NotificationPreferencesStore.getInstance().getSavedSearchAlerts(wallet),
    ],
    ['recentlyViewed', () => RecentlyViewedStore.getInstance().list(wallet)],
    ['sessions', () => SessionStore.getInstance().listForWallet(wallet)],
    [
      'milestoneEndorsements',
      () => MilestoneEndorsementStore.getInstance().listForWallet(wallet),
    ],
    [
      'trackedUploads',
      () => UploadTrackingStore.getInstance().listForWallet(wallet),
    ],
  ];
  for (const [name, read] of syncSections) {
    try {
      (sections as Record<string, unknown>)[name] = read();
    } catch (err) {
      errors.push(
        `${name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (isBackendUserDataConfigured()) {
    try {
      sections.backend = await fetchBackendUserData(wallet);
    } catch (err) {
      sections.backend = null;
      errors.push(
        `backend: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const excluded: ExcludedSection[] = [
    {
      name: 'onboardingSync',
      reason:
        'A pending offline onboarding submission lives only in your browser (IndexedDB) until it syncs on-chain — the server cannot read it. It is cleared from your browser when you request deletion.',
    },
    {
      name: 'contactDetailsCache',
      reason:
        'Contact details are never persisted (in-memory SWR cache, 15-minute TTL) per docs/contact-details-privacy.md — there is nothing stored to export.',
    },
    {
      name: 'messaging',
      reason:
        'Chat message history is held by a separate off-chain chat service (lib/messaging/* proxies to it) and is not part of this platform’s stores. Out of scope for this export; extend the registry if that service gains a wallet-scoped export.',
    },
  ];

  if (!isBackendUserDataConfigured()) {
    excluded.push({
      name: 'backend',
      reason:
        'The backend data service (referrals, academies, milestone submissions) is not configured on this deployment (BACKEND_SERVICE_TOKEN is unset).',
    });
  }
  excluded.push({
    name: 'sponsorshipWaitlist',
    reason:
      'Sponsorship waitlist signups are keyed by email, not wallet, so they cannot be matched to this export. Contact support from the email you signed up with to export or delete that entry.',
  });

  if (errors.length > 0) {
    excluded.push({
      name: 'collectionErrors',
      reason: `One or more stores failed to read: ${errors.join('; ')}`,
    });
  }

  const onChain = await collectOnChainData(wallet);
  if (onChain?.events?.asPlayer?.status === 'ok') {
    sections.contactAccessLog = contactAccessLogFromOnChainEvents(
      onChain.events.asPlayer.data,
    );
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    wallet,
    exportedAt: new Date().toISOString(),
    sections,
    onChain,
    onChainExcluded: {
      explanation:
        'On-chain data (your Stellar public key, transaction history, player registration, and payments) is stored permanently on the blockchain. It is not part of the off-chain sections above; a read-only snapshot is included in `onChain` for portability. No one — including ScoutOff — can modify or delete it.',
      explorerUrl: explorerUrlFor(wallet),
    },
    excluded,
  };
}

/**
 * Deletes every off-chain record referencing `wallet` across the in-scope
 * stores, and anonymizes (rather than deletes) admin audit log rows that
 * reference it. This is the deletion-cascade counterpart to
 * {@link collectUserData} — both iterate the same stores so what is
 * exported is exactly what is deletable/anonymizable. Throws if any store
 * fails, so a partial deletion is never reported as success — callers
 * (app/api/data-deletion/request/route.ts) must await this and only confirm
 * success to the user once it resolves.
 *
 * The Express backend is called last, after every local store is cleared.
 * If it fails (or is unconfigured in production) the local deletion still
 * stands and the failure is returned in `failed`, so the route can report a
 * partial deletion instead of silently claiming success. Retrying is safe:
 * every step is idempotent.
 */
export async function deleteUserData(wallet: string): Promise<{
  removed: Record<string, number>;
  anonymized: Record<string, number>;
  failed: Record<string, string>;
}> {
  const removed: Record<string, number> = {};
  const anonymized: Record<string, number> = {};
  const failed: Record<string, string> = {};

  removed.watchlist = WatchlistStore.getInstance().clearForWallet(wallet);
  removed.savedSearches = SavedSearchStore.getInstance().clearForWallet(wallet);
  removed.savedSearchAlerts =
    SavedSearchAlertStore.getInstance().clearForWallet(wallet);
  removed.notificationPreferences =
    NotificationPreferencesStore.getInstance().clearForWallet(wallet);
  removed.notificationReadIds =
    NotificationReadStore.getInstance().clearForWallet(wallet);
  removed.milestoneDisputes =
    MilestoneDisputeStore.getInstance().deleteForWallet(wallet);
  removed.activeUploadSessions = await clearSessionsForWallet(wallet);
  removed.recentlyViewed =
    RecentlyViewedStore.getInstance().clearForWallet(wallet);
  removed.milestoneEndorsements =
    MilestoneEndorsementStore.getInstance().deleteForWallet(wallet);
  // Revoke first so no live session survives if the delete below fails.
  const sessions = SessionStore.getInstance();
  sessions.revokeAllForWallet(wallet);
  removed.sessions = sessions.deleteForWallet(wallet);

  // Retained-not-deleted: see UploadTrackingStore.anonymizeWallet.
  anonymized.trackedUploads =
    UploadTrackingStore.getInstance().anonymizeWallet(wallet);

  // Retained-not-deleted: see AdminAuditStore.anonymizeWallet's doc comment.
  anonymized.adminAuditLog =
    AdminAuditStore.getInstance().anonymizeWallet(wallet);

  if (isBackendUserDataConfigured()) {
    try {
      const backend = await deleteBackendUserData(wallet);
      for (const [k, v] of Object.entries(backend.removed)) {
        removed[`backend.${k}`] = v;
      }
      for (const [k, v] of Object.entries(backend.anonymized)) {
        anonymized[`backend.${k}`] = v;
      }
    } catch (err) {
      failed.backend = err instanceof Error ? err.message : String(err);
    }
  } else if (process.env.NODE_ENV === 'production') {
    failed.backend = 'Backend data service is not configured';
  }

  return { removed, anonymized, failed };
}
