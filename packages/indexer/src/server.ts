import * as crypto from 'crypto';
import * as http from 'http';
import { IndexerMetrics } from './metrics/IndexerMetrics';
import { getLastLedgerInfo, getLedgerLag, getRole } from './ledgerTracker';
import {
  startEventPolling,
  isEventType,
  getLastPollError,
  loadConfigFromEnv,
  createRpcClient,
  type EventPollerHandle,
} from './eventPoller';
import {
  EventStore,
  MAX_LIMIT,
  MAX_PLAYERS_LIMIT,
  decodePlayerCursor,
  type PlayerQueryFilter,
  type PlayerRecord,
  type EventRecord,
  type QueryFilter,
  type WalletApprovalWindow,
  type AnalyticsBucket,
  type AnalyticsTimeseriesPoint,
  type AnalyticsTotals,
  type ReindexJobRecord,
} from './db/eventStore';
import { closeStore, createPgPoolFromEnv, getStore, initStore } from './db';
import { LeaderElector } from './leaderElection';
import type { EventType } from './metrics/IndexerMetrics';
import {
  logger,
  parseTraceparent,
  newTraceContext,
  withTraceContext,
  makeChildTraceparent,
  TRACEPARENT_HEADER,
} from './logger';

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3001;

const startTime = Date.now();

/** How long a fresh indexer may report `starting` before it's `unhealthy`. */
const STARTUP_GRACE_MS = 120_000;
/** A last successful poll older than this marks the indexer `degraded`. */
const STALE_AFTER_MS = 60_000;
const MAX_LEDGER_LAG = process.env.HEALTH_MAX_LEDGER_LAG
  ? parseInt(process.env.HEALTH_MAX_LEDGER_LAG, 10)
  : 100;
const SHUTDOWN_TIMEOUT_MS = 10_000;

export type HealthStatus = 'starting' | 'ok' | 'degraded' | 'unhealthy';

export interface HealthInput {
  now: number;
  startedAt: number;
  lastIngestedAt: number; // 0 = never
  pollerRunning: boolean;
  pollerHealthy: boolean; // false after repeated consecutive RPC failures
  ledgerLag: number;
}

/**
 * Health state machine (issue #1334): starting → ok → degraded → unhealthy.
 * `unhealthy` means the poller isn't running, keeps failing, or hasn't
 * ingested anything by the end of the startup grace period.
 */
export function computeHealthStatus(input: HealthInput): HealthStatus {
  if (!input.pollerRunning || !input.pollerHealthy) return 'unhealthy';
  if (input.lastIngestedAt === 0) {
    return input.now - input.startedAt < STARTUP_GRACE_MS
      ? 'starting'
      : 'unhealthy';
  }
  if (
    input.now - input.lastIngestedAt > STALE_AFTER_MS ||
    input.ledgerLag > MAX_LEDGER_LAG
  ) {
    return 'degraded';
  }
  return 'ok';
}

let poller: EventPollerHandle | null = null;
let pollerStartError: string | null = null;

/** Records the running poller (or why it failed to start) for /health. */
export function setPollerState(
  handle: EventPollerHandle | null,
  startError: string | null = null,
): void {
  poller = handle;
  pollerStartError = startError;
}

function isPollerRunning(): boolean {
  return poller?.isRunning() ?? false;
}

/** When set, /metrics is served only on this internal port (404 on the main port). */
const METRICS_PORT: number | null = (() => {
  const n = Number.parseInt(process.env.METRICS_PORT ?? '', 10);
  return Number.isInteger(n) && n > 0 ? n : null;
})();
/** When set, /metrics on the main port requires `Authorization: Bearer <token>`. */
const METRICS_BEARER_TOKEN = process.env.METRICS_BEARER_TOKEN ?? '';

/**
 * Returns true when the request is authorised to access /metrics.
 * If no token is configured, all requests are allowed.
 * If a token is configured, the request must supply "Authorization: Bearer <token>".
 * The comparison is constant-time to prevent timing attacks.
 */
export function isMetricsAuthorised(req: http.IncomingMessage): boolean {
  if (!METRICS_BEARER_TOKEN) return true;

  const authHeader = req.headers['authorization'] ?? '';
  if (!authHeader.startsWith('Bearer ')) return false;

  const supplied = authHeader.slice('Bearer '.length);
  const key = crypto.randomBytes(32);
  const a = crypto.createHmac('sha256', key).update(supplied).digest();
  const b = crypto
    .createHmac('sha256', key)
    .update(METRICS_BEARER_TOKEN)
    .digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Reads the most recent reindex job (issue #1823) for /health and /metrics.
 * Never throws: a missing table (pre-migration) or query failure must not
 * take down the health endpoint.
 */
async function readLatestReindexJob(): Promise<ReindexJobRecord | null> {
  try {
    return await getStore().getLatestReindexJob();
  } catch (err) {
    logger.warn('Failed to read reindex job status', { err });
    return null;
  }
}

/** Compact reindex job summary exposed on /health. */
function toHealthReindexJob(job: ReindexJobRecord | null) {
  if (!job) return null;
  const total = Math.max(0, job.toLedger - job.fromLedger + 1);
  const processed = Math.max(0, job.lastLedger - job.fromLedger + 1);
  return {
    id: job.id,
    state: job.state,
    fromLedger: job.fromLedger,
    toLedger: job.toLedger,
    lastLedger: job.lastLedger,
    progressPercent:
      total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0,
    updatedAt: job.updatedAt,
    error: job.error,
  };
}

async function handleHealth(res: http.ServerResponse): Promise<void> {
  const role = getRole();
  const now = Date.now();
  const reindexJob = toHealthReindexJob(await readLatestReindexJob());

  if (role === 'follower') {
    // Followers don't poll; report the leader's progress from the shared
    // checkpoint instead of this process's (idle) ledgerTracker.
    const checkpoint = await getStore().getCheckpoint();
    const checkpointAgeMs = checkpoint ? now - checkpoint.updatedAt : null;
    return sendJson(res, 200, {
      status:
        checkpointAgeMs !== null && checkpointAgeMs <= STALE_AFTER_MS
          ? 'ok'
          : 'degraded',
      role,
      lastLedger: checkpoint?.lastLedger ?? 0,
      leaderLag: checkpoint
        ? Math.max(0, checkpoint.networkLedger - checkpoint.lastLedger)
        : null,
      leaderCheckpointAgeMs: checkpointAgeMs,
      reindexJob,
      uptime: Math.floor((now - startTime) / 1000),
    });
  }

  const { lastLedger, timestamp } = getLastLedgerInfo();
  const pollerRunning = isPollerRunning();
  const ledgerLag = getLedgerLag();
  const status = computeHealthStatus({
    now,
    startedAt: startTime,
    lastIngestedAt: timestamp,
    pollerRunning,
    pollerHealthy: IndexerMetrics.getInstance().snapshot().isHealthy,
    ledgerLag,
  });
  sendJson(res, status === 'unhealthy' ? 503 : 200, {
    status,
    role,
    lastLedger,
    lastUpdated: timestamp > 0 ? timestamp : null,
    ledgerLag,
    pollerRunning,
    lastError: pollerStartError ?? getLastPollError(),
    reindexJob,
    uptime: Math.floor((now - startTime) / 1000),
  });
}

/** Numeric gauge value for a reindex job state (issue #1823). */
function reindexStateValue(state: string): number {
  switch (state) {
    case 'running':
      return 1;
    case 'completed':
      return 2;
    case 'failed':
      return 3;
    case 'paused':
      return 4;
    default:
      return 0;
  }
}

async function handleMetrics(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  if (!isMetricsAuthorised(req)) {
    res.writeHead(401, {
      'WWW-Authenticate': 'Bearer realm="indexer-metrics"',
      'Content-Type': 'text/plain',
    });
    res.end('Unauthorized');
    return;
  }

  const reindexJob = await readLatestReindexJob();

  // Content negotiation: Accept: application/json → JSON snapshot.
  const accept = req.headers['accept'] ?? '';
  if (accept.includes('application/json')) {
    const snap = IndexerMetrics.getInstance().snapshot();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ...snap,
        reindexJob: toHealthReindexJob(reindexJob),
      }),
    );
    return;
  }

  const snap = IndexerMetrics.getInstance().snapshot();
  const lag = getLedgerLag();

  const lines: string[] = [
    '# HELP scoutoff_indexer_events_total Total events processed by type',
    '# TYPE scoutoff_indexer_events_total counter',
    ...Object.entries(snap.eventCounts).map(
      ([type, count]) =>
        `scoutoff_indexer_events_total{type="${type}"} ${count}`,
    ),
    '# HELP scoutoff_indexer_unknown_events_total Total events with an unknown topic or contract version',
    '# TYPE scoutoff_indexer_unknown_events_total counter',
    `scoutoff_indexer_unknown_events_total ${snap.unknownEvents}`,
    '# HELP scoutoff_indexer_processed_total Total events processed (all types)',
    '# TYPE scoutoff_indexer_processed_total counter',
    `scoutoff_indexer_processed_total ${snap.totalProcessed}`,
    '# HELP scoutoff_indexer_errors_total Total processing failures',
    '# TYPE scoutoff_indexer_errors_total counter',
    `scoutoff_indexer_errors_total ${snap.totalFailures}`,
    '# HELP scoutoff_indexer_error_rate_percent Failure rate as a percentage',
    '# TYPE scoutoff_indexer_error_rate_percent gauge',
    `scoutoff_indexer_error_rate_percent ${snap.errorRatePercent.toFixed(4)}`,
    '# HELP scoutoff_indexer_latency_avg_ms Processing latency EMA in milliseconds',
    '# TYPE scoutoff_indexer_latency_avg_ms gauge',
    `scoutoff_indexer_latency_avg_ms ${snap.latencyAvgMs.toFixed(4)}`,
    '# HELP scoutoff_indexer_latency_p95_ms Processing latency p95 in milliseconds (sliding window)',
    '# TYPE scoutoff_indexer_latency_p95_ms gauge',
    `scoutoff_indexer_latency_p95_ms ${snap.latencyP95Ms.toFixed(4)}`,
    '# HELP scoutoff_indexer_ledger_lag Difference between network ledger and last indexed ledger',
    '# TYPE scoutoff_indexer_ledger_lag gauge',
    `scoutoff_indexer_ledger_lag ${lag}`,
    '# HELP scoutoff_indexer_healthy 1 if indexer is healthy, 0 otherwise',
    '# TYPE scoutoff_indexer_healthy gauge',
    `scoutoff_indexer_healthy ${snap.isHealthy ? 1 : 0}`,
    '# HELP scoutoff_indexer_poller_running 1 if the event poller is running, 0 otherwise',
    '# TYPE scoutoff_indexer_poller_running gauge',
    `scoutoff_indexer_poller_running ${isPollerRunning() ? 1 : 0}`,
    '# HELP scoutoff_indexer_is_leader 1 if this replica holds the polling leader lock, 0 otherwise',
    '# TYPE scoutoff_indexer_is_leader gauge',
    `scoutoff_indexer_is_leader ${getRole() === 'leader' ? 1 : 0}`,
    '# HELP scoutoff_indexer_reindex_job_state Latest reindex job state (0=none, 1=running, 2=completed, 3=failed, 4=paused)',
    '# TYPE scoutoff_indexer_reindex_job_state gauge',
    `scoutoff_indexer_reindex_job_state ${reindexJob ? reindexStateValue(reindexJob.state) : 0}`,
    '# HELP scoutoff_indexer_reindex_job_progress_percent Progress of the latest reindex job as a percentage',
    '# TYPE scoutoff_indexer_reindex_job_progress_percent gauge',
    `scoutoff_indexer_reindex_job_progress_percent ${
      toHealthReindexJob(reindexJob)?.progressPercent ?? 0
    }`,
  ];

  res.writeHead(200, {
    'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
  });
  res.end(lines.join('\n') + '\n');
}

const PLAYER_EVENTS_PATH = /^\/players\/([^/]+)\/events$/;
const VALIDATOR_EVENTS_PATH = /^\/validators\/([^/]+)\/events$/;
const activeStreams = new Set<http.ServerResponse>();

/**
 * Max length for a region/position filter value — guards against absurd
 * query strings; real values are short slugs/labels ("West Africa", "ST").
 */
const MAX_FILTER_VALUE_LENGTH = 100;

/**
 * GET /stream?topics=<comma-separated>&wallet=<address>
 *
 * Server-Sent Events endpoint. Pushes decoded contract events to the client
 * as they are ingested. Supports:
 *
 *   - `topics`      comma-separated list of event types to filter on;
 *                   omit or leave blank to receive all topics.
 *   - `wallet`      only receive events that involve this wallet address
 *                   (playerId, scout, or validator field).
 *   - `Last-Event-ID` HTTP header: the client's last received event id
 *                   (the DB row id). On reconnect, any events whose id >
 *                   Last-Event-ID are replayed before live streaming begins.
 *
 * Heartbeats (`: heartbeat\n\n`) are sent every 25 s so proxies and load
 * balancers don't close idle connections.
 *
 * Scaling note: fan-out is in-process. A horizontally-scaled deployment
 * would replace the EventStore subscriber registry with Redis pub/sub.
 */
function handleStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
): void {
  const topicsParam = url.searchParams.get('topics') ?? '';
  const topics = topicsParam
    ? topicsParam
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
    : [];
  const wallet = url.searchParams.get('wallet') ?? null;

  // Last-Event-ID resume: replay missed events before entering live mode.
  const lastEventIdHeader = req.headers['last-event-id'];
  const lastEventId =
    typeof lastEventIdHeader === 'string' && lastEventIdHeader !== ''
      ? parseInt(lastEventIdHeader, 10)
      : null;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const store = EventStore.getInstance();

  // Helper: serialise one EventRecord as an SSE message.
  function sendEvent(record: EventRecord): void {
    const payload = JSON.stringify(record);
    res.write(`id: ${record.id}\nevent: ${record.type}\ndata: ${payload}\n\n`);
  }

  // Replay missed events if Last-Event-ID was provided.
  if (lastEventId !== null && !Number.isNaN(lastEventId)) {
    const filter = {
      ...(topics.length > 0 && {
        type: topics[0] as import('./db/eventStore').QueryFilter['type'],
      }),
      limit: 200,
    };
    // Fetch recent events and replay those with id > lastEventId.
    const { events } = store.getEvents(filter);
    const missed = events
      .filter((e) => e.id > lastEventId)
      .sort((a, b) => a.id - b.id);
    for (const event of missed) {
      const walletMatch =
        !wallet ||
        event.playerId === wallet ||
        event.scout === wallet ||
        event.validator === wallet;
      const topicMatch = topics.length === 0 || topics.includes(event.type);
      if (topicMatch && walletMatch) {
        sendEvent(event);
      }
    }
  }

  // Subscribe to live events.
  const unsubscribe = store.subscribe(topics, wallet, (record) => {
    sendEvent(record);
  });

  // Heartbeat every 25 s.
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 25_000);

  activeStreams.add(res);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    unsubscribe();
    activeStreams.delete(res);
  };

  // The response stays open for the lifetime of the SSE connection.
  res.on('close', cleanup);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Parses and validates the shared `type`/`limit`/`before` query params for the event endpoints. */
function parseQueryFilter(
  searchParams: URLSearchParams,
): { ok: true; filter: QueryFilter } | { ok: false; error: string } {
  const filter: QueryFilter = {};

  const type = searchParams.get('type');
  if (type !== null) {
    if (!isEventType(type)) {
      return { ok: false, error: `Unknown event type: ${type}` };
    }
    filter.type = type as EventType;
  }

  const limitParam = searchParams.get('limit');
  if (limitParam !== null) {
    const limit = Number(limitParam);
    if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_LIMIT) {
      return { ok: false, error: `limit must be between 1 and ${MAX_LIMIT}` };
    }
    filter.limit = limit;
  }

  const beforeParam = searchParams.get('before');
  if (beforeParam !== null) {
    const before = Number(beforeParam);
    if (!Number.isInteger(before) || before < 0) {
      return {
        ok: false,
        error: 'before must be a non-negative integer ledger sequence',
      };
    }
    filter.before = before;
  }

  const afterParam = searchParams.get('after');
  if (afterParam !== null) {
    const after = Number(afterParam);
    if (!Number.isInteger(after) || after < 0) {
      return {
        ok: false,
        error: 'after must be a non-negative integer ledger sequence',
      };
    }
    filter.after = after;
  }

  return { ok: true, filter };
}

async function handleEventsQuery(
  url: URL,
  res: http.ServerResponse,
  playerId?: string,
): Promise<void> {
  const parsed = parseQueryFilter(url.searchParams);
  if (!parsed.ok) {
    return sendJson(res, 400, { error: parsed.error });
  }

  const store = getStore();
  const result = playerId
    ? await store.getEventsByPlayer(playerId, parsed.filter)
    : await store.getEvents(parsed.filter);

  sendJson(res, 200, result);
}

async function handleValidatorEventsQuery(
  url: URL,
  res: http.ServerResponse,
  validatorAddress: string,
): Promise<void> {
  const parsed = parseQueryFilter(url.searchParams);
  if (!parsed.ok) {
    return sendJson(res, 400, { error: parsed.error });
  }

  const result = await getStore().getEvents({
    ...parsed.filter,
    validator: validatorAddress,
  });

  sendJson(res, 200, result);
}

/**
 * Parses and validates query params for GET /players (issue #1298):
 * `region`, `position`, `minLevel` (0–3), `cursor` (opaque keyset token from
 * a previous page), `createdAfter` (unix seconds), `limit` (positive
 * integer; values above 50 are capped by the store per the endpoint's
 * `limit ≤ 50` contract).
 */
function parsePlayersQuery(searchParams: URLSearchParams):
  | {
      ok: true;
      filter: PlayerQueryFilter;
    }
  | { ok: false; error: string } {
  const filter: PlayerQueryFilter = {};

  const region = searchParams.get('region');
  if (region !== null) {
    if (region.length > MAX_FILTER_VALUE_LENGTH) {
      return { ok: false, error: 'region is too long' };
    }
    if (region !== '') filter.region = region;
  }

  const position = searchParams.get('position');
  if (position !== null) {
    if (position.length > MAX_FILTER_VALUE_LENGTH) {
      return { ok: false, error: 'position is too long' };
    }
    if (position !== '') filter.position = position;
  }

  const minLevelParam = searchParams.get('minLevel');
  if (minLevelParam !== null) {
    const minLevel = Number(minLevelParam);
    if (!Number.isInteger(minLevel) || minLevel < 0 || minLevel > 3) {
      return {
        ok: false,
        error: 'minLevel must be an integer between 0 and 3',
      };
    }
    filter.minLevel = minLevel;
  }

  const limitParam = searchParams.get('limit');
  if (limitParam !== null) {
    const limit = Number(limitParam);
    if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_PLAYERS_LIMIT) {
      return {
        ok: false,
        error: `limit must be between 1 and ${MAX_PLAYERS_LIMIT}`,
      };
    }
    filter.limit = limit;
  }

  const cursor = searchParams.get('cursor');
  if (cursor !== null) {
    if (decodePlayerCursor(cursor) === null) {
      return { ok: false, error: 'cursor is not a valid pagination cursor' };
    }
    filter.cursor = cursor;
  }

  const createdAfterParam = searchParams.get('createdAfter');
  if (createdAfterParam !== null) {
    const createdAfter = Number(createdAfterParam);
    if (!Number.isInteger(createdAfter) || createdAfter < 0) {
      return {
        ok: false,
        error: 'createdAfter must be a non-negative integer timestamp',
      };
    }
    filter.createdAfter = createdAfter;
  }

  return { ok: true, filter };
}

/**
 * Maps a materialized row to the frontend's `Player` shape (vitals nested
 * under one key, `milestones` always an empty array — the scout grid loads
 * milestones in batch via useMilestonesBatch, never from discovery).
 */
function toApiPlayer(record: PlayerRecord) {
  return {
    id: record.id,
    wallet: record.wallet,
    vitals: {
      name: record.name,
      age: record.age,
      position: record.position,
      region: record.region,
      nationality: record.nationality,
    },
    ipfsHash: record.ipfsHash,
    progressLevel: record.progressLevel,
    milestones: [],
    createdAt: record.createdAt,
  };
}

/** GET /players — paginated, filterable scout-discovery query. */
function handlePlayersQuery(url: URL, res: http.ServerResponse): void {
  const parsed = parsePlayersQuery(url.searchParams);
  if (!parsed.ok) {
    return sendJson(res, 400, { error: parsed.error });
  }

  try {
    const result = EventStore.getInstance().getPlayers(parsed.filter);
    sendJson(res, 200, {
      players: result.players.map(toApiPlayer),
      nextCursor: result.nextCursor,
      total: result.total,
    });
  } catch (err) {
    // getPlayers throws only for a malformed cursor (re-validated here as
    // defense in depth — the parse above already rejected obvious garbage).
    sendJson(res, 400, {
      error: err instanceof Error ? err.message : 'Invalid query',
    });
  }
}

const MAX_BODY_BYTES = 64 * 1024; // generous for a few hundred wallet+since pairs

/** Reads and JSON-parses a request body, capped at MAX_BODY_BYTES to bound memory use. */
function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(
          chunks.length
            ? JSON.parse(
                Buffer.concat(chunks as unknown as Uint8Array[]).toString(
                  'utf8',
                ),
              )
            : {},
        );
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * POST /validators/approval-counts — the academy-scoped rollup's building
 * block (issue #1172). Body: `{ start, end, wallets: [{ wallet, since }] }`.
 * Returns `{ range: { start, end }, counts: { [wallet]: number } }`.
 *
 * Grouping by academy itself doesn't happen here: the indexer has no
 * knowledge of academy_members (that lives in the separate server/ service's
 * own SQLite DB), so callers (app/api/admin/academies/rollup) pass the
 * member-wallet list they already resolved from server/ and sum the
 * per-wallet counts this returns into per-academy totals themselves.
 */
async function handleApprovalCountsQuery(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, {
      error: err instanceof Error ? err.message : 'Invalid request body',
    });
  }

  const { start, end, wallets } = (body ?? {}) as Record<string, unknown>;

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return sendJson(res, 400, {
      error: 'start and end must be numeric unix-ms timestamps',
    });
  }
  if ((start as number) > (end as number)) {
    return sendJson(res, 400, { error: 'start must be <= end' });
  }
  if (!Array.isArray(wallets)) {
    return sendJson(res, 400, { error: 'wallets must be an array' });
  }

  const parsedWallets: WalletApprovalWindow[] = [];
  for (const entry of wallets) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof (entry as Record<string, unknown>).wallet !== 'string' ||
      !Number.isFinite((entry as Record<string, unknown>).since)
    ) {
      return sendJson(res, 400, {
        error: 'each wallet entry must be { wallet: string, since: number }',
      });
    }
    parsedWallets.push({
      wallet: (entry as Record<string, unknown>).wallet as string,
      since: (entry as Record<string, unknown>).since as number,
    });
  }

  try {
    const counts = await getStore().getApprovalCountsForWallets(
      { start: start as number, end: end as number },
      parsedWallets,
    );
    return sendJson(res, 200, {
      range: { start, end },
      counts,
    });
  } catch (err) {
    return sendJson(res, 400, {
      error: err instanceof Error ? err.message : 'Query failed',
    });
  }
}

/** Short-lived cache for aggregate analytics responses (issue #1821). */
const ANALYTICS_CACHE_TTL_MS = 60_000;
const ANALYTICS_CACHE_MAX_ENTRIES = 200;
const analyticsCache = new Map<
  string,
  { expiresAt: number; body: unknown }
>();

function getCachedAnalytics(key: string): unknown | undefined {
  const entry = analyticsCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    analyticsCache.delete(key);
    return undefined;
  }
  return entry.body;
}

function setCachedAnalytics(key: string, body: unknown): void {
  if (analyticsCache.size >= ANALYTICS_CACHE_MAX_ENTRIES) {
    // Evict the oldest insertion (Map preserves insertion order).
    const oldest = analyticsCache.keys().next().value;
    if (oldest !== undefined) analyticsCache.delete(oldest);
  }
  analyticsCache.set(key, {
    expiresAt: Date.now() + ANALYTICS_CACHE_TTL_MS,
    body,
  });
}

const VALID_ANALYTICS_BUCKETS: readonly AnalyticsBucket[] = [
  'day',
  'week',
  'month',
];

function isAnalyticsBucket(value: string): value is AnalyticsBucket {
  return (VALID_ANALYTICS_BUCKETS as readonly string[]).includes(value);
}

/**
 * Parses a `from`/`to` query param into a unix-ms timestamp. Accepts either
 * unix milliseconds or unix seconds (values below 1e12 are treated as
 * seconds) so callers can pass either convention.
 */
function parseAnalyticsTimestamp(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return { ok: false, error: 'from/to must be non-negative timestamps' };
  }
  return { ok: true, value: n < 1e12 ? n * 1000 : n };
}

/**
 * GET /analytics/timeseries?type=<eventType>&bucket=day|week|month&from=&to=
 *
 * Server-side aggregation (issue #1821): returns
 * `[{ bucketStart, count, sumXlm? }]` computed in SQL so admin charts no
 * longer page through the full event history in the browser. Buckets are
 * UTC-aligned; `week` buckets start on Monday (ISO week). `from`/`to` are
 * inclusive unix-ms (or unix-second) timestamps and are optional.
 */
async function handleAnalyticsTimeseriesQuery(
  url: URL,
  res: http.ServerResponse,
): Promise<void> {
  const type = url.searchParams.get('type');
  if (type === null || !isEventType(type)) {
    return sendJson(res, 400, {
      error: `type must be one of the known event types${
        type === null ? '' : `: ${type}`
      }`,
    });
  }

  const bucketParam = url.searchParams.get('bucket') ?? 'day';
  if (!isAnalyticsBucket(bucketParam)) {
    return sendJson(res, 400, {
      error: 'bucket must be one of day, week, month',
    });
  }

  let from: number | undefined;
  const fromParam = url.searchParams.get('from');
  if (fromParam !== null && fromParam !== '') {
    const parsed = parseAnalyticsTimestamp(fromParam);
    if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });
    from = parsed.value;
  }

  let to: number | undefined;
  const toParam = url.searchParams.get('to');
  if (toParam !== null && toParam !== '') {
    const parsed = parseAnalyticsTimestamp(toParam);
    if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });
    to = parsed.value;
  }

  if (from !== undefined && to !== undefined && from > to) {
    return sendJson(res, 400, { error: 'from must be <= to' });
  }

  const cacheKey = `ts:${type}:${bucketParam}:${from ?? ''}:${to ?? ''}`;
  const cached = getCachedAnalytics(cacheKey);
  if (cached !== undefined) {
    return sendJson(res, 200, cached);
  }

  try {
    const points: AnalyticsTimeseriesPoint[] =
      await getStore().getAnalyticsTimeseries({
        type: type as EventType,
        bucket: bucketParam,
        from,
        to,
      });
    const body = { type, bucket: bucketParam, timezone: 'UTC', points };
    setCachedAnalytics(cacheKey, body);
    return sendJson(res, 200, body);
  } catch (err) {
    return sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Query failed',
    });
  }
}

/**
 * GET /analytics/totals
 *
 * Headline KPIs (issue #1821): distinct players, distinct scouts, milestone
 * approvals and fee totals, all computed in SQL. Optional `from`/`to` bound
 * the window (unix-ms or unix-second, inclusive).
 */
async function handleAnalyticsTotalsQuery(
  url: URL,
  res: http.ServerResponse,
): Promise<void> {
  let from: number | undefined;
  const fromParam = url.searchParams.get('from');
  if (fromParam !== null && fromParam !== '') {
    const parsed = parseAnalyticsTimestamp(fromParam);
    if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });
    from = parsed.value;
  }

  let to: number | undefined;
  const toParam = url.searchParams.get('to');
  if (toParam !== null && toParam !== '') {
    const parsed = parseAnalyticsTimestamp(toParam);
    if (!parsed.ok) return sendJson(res, 400, { error: parsed.error });
    to = parsed.value;
  }

  if (from !== undefined && to !== undefined && from > to) {
    return sendJson(res, 400, { error: 'from must be <= to' });
  }

  const cacheKey = `totals:${from ?? ''}:${to ?? ''}`;
  const cached = getCachedAnalytics(cacheKey);
  if (cached !== undefined) {
    return sendJson(res, 200, cached);
  }

  try {
    const totals: AnalyticsTotals = await getStore().getAnalyticsTotals({
      from,
      to,
    });
    const body = { timezone: 'UTC', ...totals };
    setCachedAnalytics(cacheKey, body);
    return sendJson(res, 200, body);
  } catch (err) {
    return sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Query failed',
    });
  }
}

/** Decodes a percent-encoded path segment, returning null if it is malformed. */
function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
}

function handleUnexpectedError(res: http.ServerResponse, err: unknown): void {
  logger.error('Unhandled indexer request error', { err });
  if (!res.headersSent) {
    sendJson(res, 500, { error: 'internal server error' });
  } else {
    res.end();
  }
}

function route(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void | Promise<void> {
  // Issue #1478: propagate W3C trace context through every request so log
  // lines carry the same traceId as the upstream Next.js request that
  // triggered them. Echo a child span back on the response so the caller
  // can confirm the traceparent was received.
  const traceCtx =
    parseTraceparent(req.headers[TRACEPARENT_HEADER] as string | undefined) ??
    newTraceContext();
  res.setHeader(TRACEPARENT_HEADER, makeChildTraceparent(traceCtx));

  return withTraceContext(traceCtx, () => {
    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/health') {
      return handleHealth(res);
    }
    if (req.method === 'GET' && url.pathname === '/metrics') {
      if (METRICS_PORT !== null) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      return handleMetrics(req, res);
    }
    if (req.method === 'GET' && url.pathname === '/analytics/timeseries') {
      return handleAnalyticsTimeseriesQuery(url, res);
    }
    if (req.method === 'GET' && url.pathname === '/analytics/totals') {
      return handleAnalyticsTotalsQuery(url, res);
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      return handleEventsQuery(url, res);
    }
    if (req.method === 'GET' && url.pathname === '/stream') {
      return handleStream(req, res, url);
    }
    // Exact match — must precede the /players/:id/events regex below (which
    // wouldn't match it anyway, but the ordering documents the intent).
    if (req.method === 'GET' && url.pathname === '/players') {
      return handlePlayersQuery(url, res);
    }
    if (
      req.method === 'POST' &&
      url.pathname === '/validators/approval-counts'
    ) {
      handleApprovalCountsQuery(req, res).catch((err) =>
        handleUnexpectedError(res, err),
      );
      return;
    }
    const playerMatch = url.pathname.match(PLAYER_EVENTS_PATH);
    if (req.method === 'GET' && playerMatch) {
      const playerId = safeDecode(playerMatch[1]);
      if (playerId === null) {
        return sendJson(res, 400, { error: 'invalid path encoding' });
      }
      return handleEventsQuery(url, res, playerId);
    }
    const validatorMatch = url.pathname.match(VALIDATOR_EVENTS_PATH);
    if (req.method === 'GET' && validatorMatch) {
      const validatorId = safeDecode(validatorMatch[1]);
      if (validatorId === null) {
        return sendJson(res, 400, { error: 'invalid path encoding' });
      }
      return handleValidatorEventsQuery(url, res, validatorId);
    }

    res.writeHead(404);
    res.end('Not Found');
  });
}

export const server = http.createServer(
  (req: http.IncomingMessage, res: http.ServerResponse) => {
    Promise.resolve()
      .then(() => route(req, res))
      .catch((err) => handleUnexpectedError(res, err));
  },
);

// Separate internal metrics server, started only when METRICS_PORT is set.
// Not published to the host network in docker-compose — Prometheus scrapes it
// on the internal Docker network.
export const metricsServer: http.Server | null = METRICS_PORT
  ? http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/metrics') {
        handleMetrics(req, res).catch((err) => handleUnexpectedError(res, err));
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    })
  : null;

/**
 * Graceful shutdown (issue #1333): stop accepting connections, end SSE
 * responses, let the in-flight poll batch finish, then close the store.
 */
export async function shutdown(signal: string): Promise<void> {
  logger.info(`Indexer shutting down (${signal})`);
  const serverClosed = new Promise<void>((resolve) => {
    server.close((err) => {
      if (err) logger.warn('HTTP server close failed', { err });
      resolve();
    });
  });
  for (const response of activeStreams) response.end();

  const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
  const waitWithinBudget = <T>(task: Promise<T>): Promise<T | void> => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      task,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, deadline - Date.now())).unref();
      }),
    ]).finally(() => clearTimeout(timer));
  };
  await waitWithinBudget(
    Promise.all([serverClosed, ...(poller ? [poller.stop()] : [])]),
  );
  await waitWithinBudget(closeStore());
}

export async function startServer(): Promise<void> {
  // With INDEXER_DATABASE_URL every replica shares one Postgres store and
  // serves reads; only the advisory-lock holder polls (issue #1319).
  const store = await initStore();
  server.listen(PORT, () => {
    logger.info(`Indexer server listening on port ${PORT}`);
  });

  if (metricsServer && METRICS_PORT) {
    metricsServer.listen(METRICS_PORT, () => {
      logger.info(
        `Indexer metrics server listening on internal port ${METRICS_PORT}`,
      );
    });
  }
  // The poller needs SOROBAN_RPC_URL/CONTRACT_ID; a config error here is a
  // deploy-time misconfiguration, not a reason to bring the whole process
  // (and /health, which is useful for diagnosing exactly this) down.
  try {
    const config = loadConfigFromEnv();
    const pool = createPgPoolFromEnv();
    const elector = pool
      ? new LeaderElector(pool, {
          lockKey: process.env.INDEXER_LEADER_LOCK_KEY
            ? parseInt(process.env.INDEXER_LEADER_LOCK_KEY, 10)
            : undefined,
          leaseMs: config.pollIntervalMs,
        })
      : null;
    setPollerState(
      startEventPolling(
        config,
        createRpcClient(config),
        IndexerMetrics.getInstance(),
        store,
        elector,
      ),
    );
  } catch (err) {
    logger.error('Failed to start event poller', { err });
    setPollerState(
      null,
      err instanceof Error ? err.message : 'Failed to start event poller',
    );
  }

  const onSignal = (signal: NodeJS.Signals) => {
    shutdown(signal)
      .catch((err) => logger.error('Error during shutdown', { err }))
      .finally(() => process.exit(0));
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
}
