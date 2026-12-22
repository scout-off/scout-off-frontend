import { BACKEND_READ_TIMEOUT_MS, createClient } from './httpClient';
import type { Milestone, Player } from '@/types';

/**
 * Client for packages/indexer's query API — the off-chain, SQLite-backed
 * event store that lets the frontend read historical contract activity
 * without hitting Horizon/Soroban RPC on every page load (see
 * packages/indexer/README.md, "Querying Indexed Data").
 */
/**
 * In the browser, requests go through the same-origin proxy at
 * /api/indexer (app/api/indexer/[...path]/route.ts) — the indexer sends no
 * CORS headers and should stay off the public internet. On the server they
 * go straight to INDEXER_API_URL_INTERNAL.
 */
function indexerBaseUrl(): string {
  if (typeof window !== 'undefined') return '/api/indexer';
  return (
    process.env.INDEXER_API_URL_INTERNAL ??
    process.env.NEXT_PUBLIC_INDEXER_API_URL ??
    'http://localhost:3001'
  );
}

const indexerApi = createClient('indexer', {
  timeoutMs: BACKEND_READ_TIMEOUT_MS,
  baseURL: indexerBaseUrl(),
  headers: { 'Content-Type': 'application/json' },
});

export type IndexedEventType =
  | 'player_registered'
  | 'profile_updated'
  | 'milestone_approved'
  | 'milestone_revoked'
  | 'scout_subscribed'
  | 'player_contacted'
  | 'trial_offer_logged'
  | 'fees_withdrawn';

export interface IndexedEvent {
  id: number;
  type: IndexedEventType;
  playerId: string | null;
  scout: string | null;
  validator: string | null;
  ledger: number;
  timestamp: number;
  data: Record<string, unknown>;
}

export interface IndexedEventsPage {
  events: IndexedEvent[];
  nextCursor: number | null;
}

export interface EventQueryParams {
  type?: IndexedEventType;
  limit?: number;
  before?: number;
  after?: number;
}

/** Generic event query against GET /events — same filter shape as the player/validator-scoped variants. */
export const fetchEvents = (
  params: EventQueryParams = {},
): Promise<IndexedEventsPage> =>
  indexerApi.get('/events', { params }).then((r) => r.data);

export const fetchPlayerEvents = (
  playerId: string,
  params: EventQueryParams = {},
): Promise<IndexedEventsPage> =>
  indexerApi
    .get(`/players/${encodeURIComponent(playerId)}/events`, { params })
    .then((r) => r.data);

export const fetchValidatorEvents = (
  validatorAddress: string,
  params: EventQueryParams = {},
): Promise<IndexedEventsPage> =>
  indexerApi
    .get(`/validators/${encodeURIComponent(validatorAddress)}/events`, {
      params,
    })
    .then((r) => r.data);

// ── Scout discovery (issue #1298) ─────────────────────────────────────────────

/** Query params for GET /players — the paginated, filterable discovery list. */
export interface ListPlayersParams {
  /** Exact-match region; omit/empty = all regions. */
  region?: string;
  /** Exact-match position; omit/empty = all positions. */
  position?: string;
  /** Minimum progress level (0–3). */
  minLevel?: number;
  /** Opaque keyset cursor — `nextCursor` from a previous page. */
  cursor?: string;
  /** Page size; the endpoint caps it at 50. */
  limit?: number;
  /** Only players created after this unix-seconds timestamp (saved-search "new since last viewed" badge). */
  createdAfter?: number;
}

export interface ListPlayersResponse {
  /** Page of players in the same shape `getPlayer` returns (`milestones` always [] — the grid loads those in batch). */
  players: Player[];
  /** Pass as `cursor` to fetch the next page; null when exhausted. */
  nextCursor: string | null;
  /** Total players matching the filters, independent of the cursor. */
  total: number;
}

/**
 * Fetches one page of scout-discovery players from the indexer — the
 * paginated replacement for an on-chain `filter_players` simulation, whose
 * unbounded Vec eventually exceeds Soroban's read limits (issue #1298).
 */
export const listPlayers = (
  params: ListPlayersParams = {},
): Promise<ListPlayersResponse> =>
  indexerApi.get('/players', { params }).then((r) => r.data);

/** GET /health — indexer liveness/ledger-lag snapshot (via the proxy). */
export interface IndexerHealth {
  status: 'starting' | 'ok' | 'degraded' | 'unhealthy';
  /** Last ledger sequence the indexer has ingested. */
  lastLedger: number;
  /** Network head minus lastLedger — drives the "up to N ledgers behind" hint. */
  ledgerLag: number;
  pollerRunning: boolean;
  lastError?: string | null;
  uptime: number;
}

export const fetchIndexerHealth = (): Promise<IndexerHealth> =>
  indexerApi.get('/health').then((r) => r.data);

const MAX_PAGES = 10; // caps at 10 * 200 = 2000 events per player before giving up

/**
 * Reconstructs a player's current milestone list from the indexer's raw
 * event log: every milestone_approved is applied in ledger order, and a
 * later milestone_revoked for the same milestone_id removes it — mirroring
 * on-chain state without a second RPC round trip per milestone.
 *
 * `evidenceHash` is not part of the milestone_approved event schema (see
 * README's "Indexed Event Schema"), so it comes back empty; callers that
 * need it still have to fall back to the contract for that one field.
 */
export async function getMilestoneHistoryFromIndexer(
  playerId: string,
): Promise<Milestone[]> {
  // Pages come back newest-ledger-first (page 1 = most recent, page 2 = the
  // next-older batch, ...). Collect everything first, then replay it oldest
  // to newest so a revoke is only ever applied after the approval it revokes.
  const newestFirst: IndexedEvent[] = [];
  let cursor: number | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const { events, nextCursor } = await fetchPlayerEvents(playerId, {
      limit: 200,
      before: cursor,
    });

    newestFirst.push(...events);

    if (nextCursor === null) break;
    cursor = nextCursor;
  }

  const approved = new Map<string, Milestone>();
  for (const event of [...newestFirst].reverse()) {
    const milestoneId = event.data.milestone_id;
    if (typeof milestoneId !== 'string') continue;

    if (event.type === 'milestone_approved') {
      approved.set(milestoneId, {
        id: milestoneId,
        description:
          typeof event.data.description === 'string'
            ? event.data.description
            : '',
        evidenceHash: '',
        validator:
          typeof event.data.validator === 'string' ? event.data.validator : '',
        timestamp: event.timestamp,
      });
    } else if (event.type === 'milestone_revoked') {
      approved.delete(milestoneId);
    }
  }

  return Array.from(approved.values()).sort(
    (a, b) => a.timestamp - b.timestamp,
  );
}

/** One wallet + the earliest timestamp (inclusive, unix ms) whose approvals should count for it. */
export interface WalletApprovalWindow {
  wallet: string;
  since: number;
}

export interface ApprovalCountsResponse {
  range: { start: number; end: number };
  /** Approved-milestone count per wallet within range, keyed by wallet address. */
  counts: Record<string, number>;
}

/**
 * Calls the indexer's POST /validators/approval-counts — the building block
 * for the academy-scoped milestone rollup (issue #1172). Used server-side by
 * app/api/admin/academies/rollup, which resolves the wallet→academy mapping
 * (from server/'s academy service) and sums these per-wallet counts into
 * per-academy totals.
 */
export const fetchApprovalCountsByWallets = (
  range: { start: number; end: number },
  wallets: WalletApprovalWindow[],
): Promise<ApprovalCountsResponse> =>
  indexerApi
    .post('/validators/approval-counts', { ...range, wallets })
    .then((r) => r.data);

// ── Server-side analytics aggregates (issue #1821) ────────────────────────────

/** Time bucket granularity for GET /analytics/timeseries. Buckets are UTC-aligned. */
export type AnalyticsBucket = 'day' | 'week' | 'month';

export interface AnalyticsTimeseriesParams {
  type: IndexedEventType;
  bucket: AnalyticsBucket;
  /** Inclusive lower bound, unix seconds. */
  from?: number;
  /** Exclusive upper bound, unix seconds. */
  to?: number;
}

export interface AnalyticsTimeseriesPoint {
  /** Start of the UTC bucket, unix seconds. */
  bucketStart: number;
  count: number;
  /** Sum of the event's XLM amount, present only for value-bearing event types. */
  sumXlm?: number;
}

/**
 * GET /analytics/timeseries — counts (and XLM sums where applicable) per UTC
 * time bucket, aggregated in SQL by the indexer. Replaces client-side paging
 * through the raw event log, which silently truncated at 2,000 events/type.
 */
export const fetchAnalyticsTimeseries = (
  params: AnalyticsTimeseriesParams,
): Promise<AnalyticsTimeseriesPoint[]> =>
  indexerApi
    .get('/analytics/timeseries', { params })
    .then((r) => r.data);

export interface AnalyticsTotals {
  /** Total indexed events across all types. */
  totalEvents: number;
  /** Event count per event type. */
  countsByType: Partial<Record<IndexedEventType, number>>;
  /** Distinct registered players. */
  totalPlayers: number;
  /** Distinct subscribed scouts. */
  totalScouts: number;
  /** Total fees withdrawn, in XLM. */
  totalFeesXlm: number;
  /** Total milestone approvals. */
  totalApprovals: number;
  /** Unix seconds at which the indexer computed these totals. */
  computedAt: number;
}

/** GET /analytics/totals — headline KPIs computed server-side. */
export const fetchAnalyticsTotals = (): Promise<AnalyticsTotals> =>
  indexerApi.get('/analytics/totals').then((r) => r.data);

export interface ApprovedPlayerIdsResponse {
  /** Distinct player ids with at least one milestone_approved event. */
  playerIds: string[];
  /** True when the indexer capped the result set (callers should warn). */
  truncated?: boolean;
}

/**
 * GET /validators/approved-players — distinct player ids that have at least
 * one approved milestone, optionally scoped to a validator. Used by
 * `useApprovedPlayers` so it no longer pages through the raw event log.
 */
export const fetchApprovedPlayerIds = (
  validatorAddress?: string,
): Promise<ApprovedPlayerIdsResponse> =>
  indexerApi
    .get(
      validatorAddress
        ? `/validators/${encodeURIComponent(validatorAddress)}/approved-players`
        : '/validators/approved-players',
    )
    .then((r) => r.data);

/**
 * Result wrapper for hooks that still page through raw events: `truncated`
 * is true when the hook stopped at its page cap before exhausting the log,
 * so the UI can show a "data truncated" badge instead of silently under-reporting.
 */
export interface PagedResult<T> {
  data: T;
  truncated: boolean;
}

export default indexerApi;
