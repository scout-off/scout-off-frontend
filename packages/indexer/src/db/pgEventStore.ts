/**
 * pgEventStore — Postgres-backed `IndexerStore` for running N indexer
 * replicas against one shared database (issue #1319).
 *
 * Mirrors the SQLite `EventStore` schema and query semantics:
 *  - `INSERT ... ON CONFLICT (event_id) DO NOTHING`, so a double ingest (two
 *    leaders briefly overlapping, or a re-polled ledger range) is harmless.
 *  - The event batch and the checkpoint are written in one transaction.
 *  - The checkpoint only ever moves forward (`GREATEST`), so a stale leader
 *    that commits late can't rewind the resume point.
 *
 * Only a minimal structural slice of `pg.Pool` is used, so tests can supply
 * an in-process fake without a running Postgres.
 */
import type { EventType } from '../metrics/IndexerMetrics';
import type { DecodedEvent } from '../eventPoller';
import type { LedgerGap, LedgerGapStatus } from '../ledgerTracker';
import type {
  AnalyticsTimeseriesParams,
  AnalyticsTimeseriesPoint,
  AnalyticsTotals,
  ApprovalCountsByWallet,
  Checkpoint,
  EventRecord,
  IndexerStore,
  QueryFilter,
  QueryResult,
  WalletApprovalWindow,
} from './eventStore';
import { MAX_LIMIT } from './eventStore';

export interface PgQueryable {
  query(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface PgPoolClient extends PgQueryable {
  release(err?: Error | boolean): void;
  on?(event: 'error', listener: (err: Error) => void): unknown;
}

export interface PgPool extends PgQueryable {
  connect(): Promise<PgPoolClient>;
  end?(): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  player_id TEXT,
  scout TEXT,
  validator TEXT,
  ledger BIGINT NOT NULL,
  contract_version INTEGER NOT NULL DEFAULT 1,
  timestamp BIGINT NOT NULL,
  data JSONB NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  inserted_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_player_ledger ON events(player_id, ledger DESC);
CREATE INDEX IF NOT EXISTS idx_events_type_ledger ON events(event_type, ledger DESC);
CREATE INDEX IF NOT EXISTS idx_events_validator ON events(validator, ledger DESC);
CREATE INDEX IF NOT EXISTS idx_events_ledger ON events(ledger DESC);
CREATE INDEX IF NOT EXISTS idx_events_validator_type_timestamp ON events(validator, event_type, timestamp);
CREATE INDEX IF NOT EXISTS idx_events_type_timestamp ON events(event_type, timestamp);
CREATE TABLE IF NOT EXISTS checkpoint (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  last_ledger BIGINT NOT NULL,
  network_ledger BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_gaps (
  id BIGSERIAL PRIMARY KEY,
  gap_start BIGINT NOT NULL,
  gap_end BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  detected_at BIGINT NOT NULL,
  resolved_at BIGINT,
  UNIQUE(gap_start, gap_end)
);
CREATE INDEX IF NOT EXISTS idx_ledger_gaps_status ON ledger_gaps(status, gap_start);
`;

/**
 * Postgres trigram search index DDL for the replica players projection
 * (issue #1832), mirroring SQLite's `players_fts` trigram index.
 */
export const PG_PLAYERS_SEARCH_DDL = `
CREATE EXTENSION IF NOT EXISTS pg_trgm;
ALTER TABLE IF EXISTS players ADD COLUMN IF NOT EXISTS name_normalized TEXT;
CREATE INDEX IF NOT EXISTS idx_players_name_normalized_trgm
  ON players USING gin (name_normalized gin_trgm_ops);
`;

const INSERT_EVENT_SQL = `INSERT INTO events (event_type, player_id, scout, validator, ledger, contract_version, timestamp, data, event_id, inserted_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
ON CONFLICT (event_id) DO NOTHING`;

const UPSERT_CHECKPOINT_SQL = `INSERT INTO checkpoint (id, last_ledger, network_ledger, updated_at)
VALUES (1, $1, $2, $3)
ON CONFLICT (id) DO UPDATE SET
  last_ledger = GREATEST(checkpoint.last_ledger, EXCLUDED.last_ledger),
  network_ledger = EXCLUDED.network_ledger,
  updated_at = EXCLUDED.updated_at`;

const DEFAULT_LIMIT = 50;
const MAX_WALLETS_PER_QUERY = 500;

function fieldAsString(
  data: Record<string, unknown>,
  key: string,
): string | null {
  const v = data[key];
  return typeof v === 'string' ? v : null;
}

function rowToRecord(row: Record<string, any>): EventRecord {
  return {
    id: Number(row.id),
    type: row.event_type as EventType,
    playerId: row.player_id,
    scout: row.scout,
    validator: row.validator,
    ledger: Number(row.ledger),
    contractVersion: Number(row.contract_version ?? 1),
    timestamp: Number(row.timestamp),
    data: typeof row.data === 'string' ? JSON.parse(row.data) : row.data,
    eventId: row.event_id,
  };
}

export class PgEventStore implements IndexerStore {
  constructor(private readonly pool: PgPool) {}

  /** Creates tables/indexes if missing. Safe to run from every replica. */
  async init(): Promise<void> {
    await this.pool.query(SCHEMA);
  }

  async insertBatch(
    events: DecodedEvent[],
    checkpoint: Omit<Checkpoint, 'updatedAt'>,
  ): Promise<number> {
    const client = await this.pool.connect();
    let inserted = 0;
    try {
      await client.query('BEGIN');
      for (const e of events) {
        const res = await client.query(INSERT_EVENT_SQL, [
          e.type,
          fieldAsString(e.data, 'player_id'),
          fieldAsString(e.data, 'scout'),
          fieldAsString(e.data, 'validator'),
          e.ledger,
          e.contractVersion,
          e.timestamp,
          JSON.stringify(e.data),
          e.eventId,
          Date.now(),
        ]);
        inserted += res.rowCount ?? 0;
      }
      await client.query(UPSERT_CHECKPOINT_SQL, [
        checkpoint.lastLedger,
        checkpoint.networkLedger,
        Date.now(),
      ]);
      await client.query('COMMIT');
      return inserted;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getCheckpoint(): Promise<Checkpoint | null> {
    const { rows } = await this.pool.query(
      'SELECT last_ledger, network_ledger, updated_at FROM checkpoint WHERE id = 1',
    );
    if (rows.length === 0) return null;
    return {
      lastLedger: Number(rows[0].last_ledger),
      networkLedger: Number(rows[0].network_ledger),
      updatedAt: Number(rows[0].updated_at),
    };
  }

  async getEvents(filter: QueryFilter = {}): Promise<QueryResult> {
    const limit = Math.min(filter.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
    const clauses: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      clauses.push(sql.replace('?', `$${params.length}`));
    };

    if (filter.type) add('event_type = ?', filter.type);
    if (filter.playerId) add('player_id = ?', filter.playerId);
    if (filter.validator) add('validator = ?', filter.validator);
    if (filter.before !== undefined) add('ledger < ?', filter.before);

    params.push(limit + 1);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const { rows } = await this.pool.query(
      `SELECT * FROM events ${where} ORDER BY ledger DESC, id DESC LIMIT $${params.length}`,
      params,
    );

    const hasMore = rows.length > limit;
    const page = (hasMore ? rows.slice(0, limit) : rows).map(rowToRecord);
    return {
      events: page,
      nextCursor: hasMore ? page[page.length - 1].ledger : null,
    };
  }

  getEventsByPlayer(
    playerId: string,
    filter: Omit<QueryFilter, 'playerId'> = {},
  ): Promise<QueryResult> {
    return this.getEvents({ ...filter, playerId });
  }

  async getApprovalCountsForWallets(
    range: { start: number; end: number },
    wallets: WalletApprovalWindow[],
  ): Promise<ApprovalCountsByWallet> {
    if (wallets.length === 0) return {};
    if (wallets.length > MAX_WALLETS_PER_QUERY) {
      throw new Error(
        `getApprovalCountsForWallets: at most ${MAX_WALLETS_PER_QUERY} wallets per call (got ${wallets.length})`,
      );
    }

    const { rows } = await this.pool.query(
      `WITH member(wallet, since) AS (
         SELECT * FROM UNNEST($1::text[], $2::bigint[])
       )
       SELECT m.wallet AS wallet, COUNT(e.id)::int AS count
       FROM member m
       LEFT JOIN events e
         ON e.validator = m.wallet
        AND e.event_type = 'milestone_approved'
        AND e.timestamp >= GREATEST(m.since, $3)
        AND e.timestamp <= $4
       GROUP BY m.wallet`,
      [
        wallets.map((w) => w.wallet),
        wallets.map((w) => w.since),
        range.start,
        range.end,
      ],
    );

    const counts: ApprovalCountsByWallet = {};
    for (const row of rows) counts[row.wallet] = Number(row.count);
    return counts;
  }

  async getAnalyticsTimeseries(
    params: AnalyticsTimeseriesParams,
  ): Promise<AnalyticsTimeseriesPoint[]> {
    if (params.types.length === 0) return [];

    const bucketExpr = (col: string): string => {
      switch (params.bucket) {
        case 'day':
          return `to_char(to_timestamp(${col}) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
        case 'week':
          return `to_char(date_trunc('week', to_timestamp(${col}) AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`;
        case 'month':
          return `to_char(to_timestamp(${col}) AT TIME ZONE 'UTC', 'YYYY-MM')`;
      }
    };

    const sqlParams: unknown[] = [params.types];
    const addParam = (value: unknown) => {
      sqlParams.push(value);
      return `$${sqlParams.length}`;
    };

    if (params.distinct === 'first_seen') {
      const allScoutTypes = params.types.every(
        (t) => t === 'scout_subscribed' || t === 'player_contacted',
      );
      const entityCol = allScoutTypes ? 'scout' : 'player_id';
      const innerWhere = [
        `event_type = ANY($1::text[])`,
        `${entityCol} IS NOT NULL`,
      ];
      if (params.scout) {
        innerWhere.push(`scout = ${addParam(params.scout)}`);
      }
      const outerWhere: string[] = [];
      if (params.from !== undefined) {
        outerWhere.push(`first_ts >= ${addParam(params.from)}`);
      }
      if (params.to !== undefined) {
        outerWhere.push(`first_ts <= ${addParam(params.to)}`);
      }
      const outerWhereClause =
        outerWhere.length > 0 ? `WHERE ${outerWhere.join(' AND ')}` : '';

      const { rows } = await this.pool.query(
        `WITH first_seen AS (
           SELECT ${entityCol} AS entity_id, MIN(timestamp) AS first_ts
           FROM events
           WHERE ${innerWhere.join(' AND ')}
           GROUP BY ${entityCol}
         )
         SELECT ${bucketExpr('first_ts')} AS "bucketStart", COUNT(*)::int AS count
         FROM first_seen
         ${outerWhereClause}
         GROUP BY "bucketStart"
         ORDER BY "bucketStart" ASC`,
        sqlParams,
      );

      return rows.map((r) => ({
        bucketStart: String(r.bucketStart ?? r.bucketstart),
        count: Number(r.count),
      }));
    }

    const where = [`event_type = ANY($1::text[])`];
    if (params.from !== undefined) {
      where.push(`timestamp >= ${addParam(params.from)}`);
    }
    if (params.to !== undefined) {
      where.push(`timestamp <= ${addParam(params.to)}`);
    }
    if (params.scout) {
      where.push(`scout = ${addParam(params.scout)}`);
    }

    const includeFeeSum = params.types.every(
      (t) => t === 'player_contacted' || t === 'scout_subscribed',
    );

    const numField = (key: string) =>
      `CASE WHEN (data->>'${key}') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (data->>'${key}')::double precision ELSE NULL END`;

    const feeCaseSql = `CASE event_type
      WHEN 'player_contacted' THEN COALESCE(
        ${numField('fee_xlm')},
        ${numField('amount_xlm')},
        ${numField('contact_fee_xlm')},
        ${numField('fee')},
        ${numField('amount')},
        1.0
      )
      WHEN 'scout_subscribed' THEN COALESCE(
        ${numField('fee_xlm')},
        ${numField('amount_xlm')},
        ${numField('subscription_fee_xlm')},
        ${numField('fee')},
        ${numField('amount')},
        CASE data->>'tier'
          WHEN 'basic' THEN 5.0
          WHEN 'pro' THEN 12.0
          WHEN 'elite' THEN 20.0
          ELSE 5.0
        END
      )
      ELSE 0.0
    END`;

    const selectFee = includeFeeSum
      ? `, ROUND(SUM(${feeCaseSql})::numeric, 7)::double precision AS "sumXlm"`
      : '';

    const { rows } = await this.pool.query(
      `SELECT ${bucketExpr('timestamp')} AS "bucketStart", COUNT(*)::int AS count${selectFee}
       FROM events
       WHERE ${where.join(' AND ')}
       GROUP BY "bucketStart"
       ORDER BY "bucketStart" ASC`,
      sqlParams,
    );

    return rows.map((r) => ({
      bucketStart: String(r.bucketStart ?? r.bucketstart),
      count: Number(r.count),
      ...(includeFeeSum ? { sumXlm: Number(r.sumXlm ?? r.sumxlm ?? 0) } : {}),
    }));
  }

  async getAnalyticsTotals(): Promise<AnalyticsTotals> {
    const [{ rows: countRows }, { rows: distinctRows }, contacts, subs] =
      await Promise.all([
        this.pool.query(
          `SELECT event_type, COUNT(*)::int AS count FROM events GROUP BY event_type`,
        ),
        this.pool.query(
          `SELECT
             COUNT(DISTINCT CASE WHEN event_type = 'player_registered' THEN player_id END)::int AS players_total,
             COUNT(DISTINCT CASE WHEN event_type IN ('scout_subscribed', 'player_contacted') THEN scout END)::int AS scouts_total
           FROM events`,
        ),
        this.getAnalyticsTimeseries({
          types: ['player_contacted'],
          bucket: 'month',
        }),
        this.getAnalyticsTimeseries({
          types: ['scout_subscribed'],
          bucket: 'month',
        }),
      ]);

    const eventCounts: Record<string, number> = {};
    for (const r of countRows) {
      eventCounts[String(r.event_type)] = Number(r.count);
    }

    const totalContactFeesXlm = Number(
      contacts.reduce((sum, b) => sum + (b.sumXlm ?? 0), 0).toFixed(7),
    );
    const totalSubscriptionsXlm = Number(
      subs.reduce((sum, b) => sum + (b.sumXlm ?? 0), 0).toFixed(7),
    );

    return {
      playersTotal: Number(distinctRows[0]?.players_total ?? 0),
      scoutsTotal: Number(distinctRows[0]?.scouts_total ?? 0),
      milestonesApprovedTotal: eventCounts['milestone_approved'] ?? 0,
      milestonesRevokedTotal: eventCounts['milestone_revoked'] ?? 0,
      contactsTotal: eventCounts['player_contacted'] ?? 0,
      subscriptionsTotal: eventCounts['scout_subscribed'] ?? 0,
      totalContactFeesXlm,
      totalSubscriptionsXlm,
      totalRevenueXlm: Number(
        (totalContactFeesXlm + totalSubscriptionsXlm).toFixed(7),
      ),
      eventCounts,
    };
  }

  async recordGap(
    gapStart: number,
    gapEnd: number,
    detectedAt = Date.now(),
  ): Promise<LedgerGap> {
    const { rows } = await this.pool.query(
      `INSERT INTO ledger_gaps (gap_start, gap_end, status, detected_at, resolved_at)
       VALUES ($1, $2, 'open', $3, NULL)
       ON CONFLICT (gap_start, gap_end) DO UPDATE SET
         status = CASE WHEN ledger_gaps.status = 'closed' THEN 'open' ELSE ledger_gaps.status END,
         resolved_at = CASE WHEN ledger_gaps.status = 'closed' THEN NULL ELSE ledger_gaps.resolved_at END
       RETURNING gap_start, gap_end, status, detected_at, resolved_at`,
      [gapStart, gapEnd, detectedAt],
    );
    const row = rows[0];
    return {
      gap_start: Number(row.gap_start),
      gap_end: Number(row.gap_end),
      status: row.status as LedgerGapStatus,
      detectedAt: Number(row.detected_at),
      resolvedAt: row.resolved_at !== null ? Number(row.resolved_at) : null,
    };
  }

  async getGaps(status?: LedgerGapStatus): Promise<LedgerGap[]> {
    const { rows } = status
      ? await this.pool.query(
          `SELECT gap_start, gap_end, status, detected_at, resolved_at
           FROM ledger_gaps
           WHERE status = $1
           ORDER BY gap_start ASC, gap_end ASC`,
          [status],
        )
      : await this.pool.query(
          `SELECT gap_start, gap_end, status, detected_at, resolved_at
           FROM ledger_gaps
           ORDER BY gap_start ASC, gap_end ASC`,
        );
    return rows.map((row) => ({
      gap_start: Number(row.gap_start),
      gap_end: Number(row.gap_end),
      status: row.status as LedgerGapStatus,
      detectedAt: Number(row.detected_at),
      resolvedAt: row.resolved_at !== null ? Number(row.resolved_at) : null,
    }));
  }

  async updateGapStatus(
    gapStart: number,
    gapEnd: number,
    status: LedgerGapStatus,
    resolvedAt: number | null = status === 'closed' ? Date.now() : null,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO ledger_gaps (gap_start, gap_end, status, detected_at, resolved_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (gap_start, gap_end) DO UPDATE SET
         status = EXCLUDED.status,
         resolved_at = EXCLUDED.resolved_at`,
      [gapStart, gapEnd, status, Date.now(), resolvedAt],
    );
  }
}
