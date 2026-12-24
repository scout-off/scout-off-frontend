/**
 * Store selection (issue #1319): Postgres when INDEXER_DATABASE_URL is set
 * (multi-replica prod), otherwise the embedded SQLite `EventStore` (dev /
 * single replica).
 */
import { EventStore, type IndexerStore } from './eventStore';
import { PgEventStore, type PgPool } from './pgEventStore';

export type { IndexerStore } from './eventStore';
export type {
  TimeseriesBucket,
  TimeseriesQuery,
  TimeseriesPoint,
  AnalyticsTotals,
  ReindexJobStatus,
  ReindexJob,
  ReindexJobInput,
  ReindexProgressUpdate,
} from './types';

let pgStore: PgEventStore | null = null;
let pgPool: PgPool | null = null;

/** Creates a `pg.Pool` for INDEXER_DATABASE_URL. `pg` is loaded lazily so SQLite-only setups never need it. */
export function createPgPoolFromEnv(): PgPool | null {
  const connectionString = process.env.INDEXER_DATABASE_URL;
  if (!connectionString) return null;
  if (!pgPool) {
    const { Pool } = require('pg') as typeof import('pg');
    pgPool = new Pool({ connectionString }) as unknown as PgPool;
  }
  return pgPool;
}

/** Initialises the configured store (creates the Postgres schema if needed). */
export async function initStore(): Promise<IndexerStore> {
  const pool = createPgPoolFromEnv();
  if (!pool) {
    const store = EventStore.getInstance();
    // Issue #1832: ensure the normalized player-name search column, its
    // backfill migration and the FTS5 index exist before any search runs.
    await store.initSearchIndex();
    return store;
  }
  if (!pgStore) {
    const store = new PgEventStore(pool);
    await store.init();
    // Issue #1832: pg_trgm extension, normalized column and trigram index.
    await store.initSearchIndex();
    pgStore = store;
  }
  return pgStore;
}

/** The active store: the Postgres store once `initStore` has run, else SQLite. */
export function getStore(): IndexerStore {
  return pgStore ?? EventStore.getInstance();
}

/** Closes the active store and its Postgres pool, if configured. */
export async function closeStore(): Promise<void> {
  if (pgPool || process.env.INDEXER_DATABASE_URL) {
    const pool = pgPool;
    pgPool = null;
    pgStore = null;
    await pool?.end?.();
    return;
  }
  EventStore.getInstance().close();
}

/**
 * Runs the store's schema migrations/init (indexes for analytics bucketing and
 * the event identity key, plus the `reindex_jobs` table). Safe to call repeatedly.
 */
export async function ensureStoreSchema(): Promise<void> {
  const store = getStore();
  await store.init();
}
