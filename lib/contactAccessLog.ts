/**
 * Contact Access Log (issue #1830) — lets a player see every scout who paid to
 * unlock their contact details, newest first, with optional scout profile
 * enrichment and Stellar explorer links.
 */
import { fetchWithTimeout } from './fetchWithRetry';
import { fetchPlayerEvents, type IndexedEvent } from './indexerClient';
import { fetchScoutProfile } from './api/scoutsApi';
import { getExplorerLedgerUrl, getExplorerTxUrl } from './network';
import type { OnChainEvent } from './onChainDataCollection';

export const DEFAULT_ACCESS_LOG_LIMIT = 20;
export const MAX_ACCESS_LOG_LIMIT = 50;

export interface ContactAccessLogEntry {
  id: number;
  scoutWallet: string;
  scoutName: string | null;
  scoutOrganisation: string | null;
  /** Unix timestamp (seconds) of the unlock ledger close. */
  unlockedAt: number;
  ledger: number;
  txHash: string | null;
  /** Stellar explorer URL pointing to the transaction (or ledger when txHash is absent). */
  explorerUrl: string;
}

export interface ContactAccessLogPage {
  entries: ContactAccessLogEntry[];
  nextCursor: number | null;
}

export interface ContactAccessLogExportEntry {
  scoutWallet: string;
  unlockedAt: number;
  ledger: number;
  txHash: string | null;
  explorerUrl: string;
}

export interface ScoutProfileSummary {
  name?: string | null;
  displayName?: string | null;
  organisation?: string | null;
  organization?: string | null;
  club?: string | null;
}

export interface ContactAccessLogDeps {
  fetchPlayerEvents?: typeof fetchPlayerEvents;
  fetchScoutProfile?: (scoutId: string) => Promise<ScoutProfileSummary | null>;
}

function extractTxHash(
  data: Record<string, unknown> | undefined,
): string | null {
  const raw = data?.txHash ?? data?.tx_hash;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function parseScoutSummary(profile: ScoutProfileSummary | null | undefined): {
  name: string | null;
  organisation: string | null;
} {
  if (!profile || typeof profile !== 'object') {
    return { name: null, organisation: null };
  }
  const name =
    nonEmptyString(profile.displayName) ?? nonEmptyString(profile.name);
  const organisation =
    nonEmptyString(profile.organisation) ??
    nonEmptyString(profile.organization) ??
    nonEmptyString(profile.club);
  return { name, organisation };
}

/**
 * Queries the indexer for a player's `player_contacted` events (newest first),
 * enriches each unique scout with best-effort profile metadata, and attaches
 * Stellar explorer links.
 */
export async function loadContactAccessLog(
  playerId: string,
  opts: { limit?: number; before?: number } = {},
  deps: ContactAccessLogDeps = {},
): Promise<ContactAccessLogPage> {
  const fetchEventsFn = deps.fetchPlayerEvents ?? fetchPlayerEvents;
  const fetchProfileFn =
    deps.fetchScoutProfile ??
    ((scoutId: string) =>
      fetchScoutProfile(scoutId) as Promise<ScoutProfileSummary | null>);

  const limit = Math.min(
    Math.max(1, opts.limit ?? DEFAULT_ACCESS_LOG_LIMIT),
    MAX_ACCESS_LOG_LIMIT,
  );

  const page = await fetchEventsFn(playerId, {
    type: 'player_contacted',
    limit,
    ...(opts.before !== undefined ? { before: opts.before } : {}),
  });

  const contactEvents: IndexedEvent[] = page.events.filter(
    (e) =>
      e.type === 'player_contacted' &&
      typeof e.scout === 'string' &&
      e.scout.length > 0,
  );

  const uniqueScouts = [...new Set(contactEvents.map((e) => e.scout!))];
  const profileMap = new Map<
    string,
    { name: string | null; organisation: string | null }
  >();

  await Promise.all(
    uniqueScouts.map(async (scoutWallet) => {
      try {
        const profile = await fetchProfileFn(scoutWallet);
        profileMap.set(scoutWallet, parseScoutSummary(profile));
      } catch {
        profileMap.set(scoutWallet, { name: null, organisation: null });
      }
    }),
  );

  const entries: ContactAccessLogEntry[] = contactEvents.map((event) => {
    const scoutWallet = event.scout!;
    const summary = profileMap.get(scoutWallet) ?? {
      name: null,
      organisation: null,
    };
    const txHash = extractTxHash(event.data);
    return {
      id: event.id,
      scoutWallet,
      scoutName: summary.name,
      scoutOrganisation: summary.organisation,
      unlockedAt: event.timestamp,
      ledger: event.ledger,
      txHash,
      explorerUrl: txHash
        ? getExplorerTxUrl(txHash)
        : getExplorerLedgerUrl(event.ledger),
    };
  });

  return {
    entries,
    nextCursor: page.nextCursor,
  };
}

/**
 * Extracts portable contact-access-log entries from the player's already-collected
 * on-chain `asPlayer` events for GDPR data export (`lib/offChainDataCollection.ts`).
 */
export function contactAccessLogFromOnChainEvents(
  events: OnChainEvent[],
): ContactAccessLogExportEntry[] {
  return events
    .filter(
      (e) =>
        e.type === 'player_contacted' &&
        typeof e.scout === 'string' &&
        e.scout.length > 0,
    )
    .sort((a, b) => b.ledger - a.ledger)
    .map((e) => ({
      scoutWallet: e.scout!,
      unlockedAt: e.timestamp,
      ledger: e.ledger,
      txHash: e.txHash,
      explorerUrl: e.explorerUrl,
    }));
}

/**
 * Client helper: walks every page of the authenticated player's access log so
 * it can be included in the downloadable data export.
 */
export async function fetchAllContactAccessLog(
  playerId: string,
): Promise<ContactAccessLogEntry[]> {
  const all: ContactAccessLogEntry[] = [];
  const seen = new Set<number>();
  let before: number | undefined;
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams({
      playerId,
      limit: String(DEFAULT_ACCESS_LOG_LIMIT),
      ...(before === undefined ? {} : { before: String(before) }),
    });
    const response = await fetchWithTimeout(
      `/api/contact/access-log?${params.toString()}`,
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      throw new Error(body?.error ?? 'Unable to load contact access history');
    }
    const result = (await response.json()) as ContactAccessLogPage;
    all.push(...result.entries);
    if (result.nextCursor === null) return all;
    if (seen.has(result.nextCursor)) {
      throw new Error('Contact access history returned a repeated cursor');
    }
    seen.add(result.nextCursor);
    before = result.nextCursor;
  }
  throw new Error('Contact access history exceeds the export limit');
}
