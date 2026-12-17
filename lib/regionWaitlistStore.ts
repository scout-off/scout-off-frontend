/**
 * regionWaitlistStore — SQLite-backed persistence for the "coming soon"
 * waitlist that players/scouts in not-yet-supported regions sign up to
 * (issue #640).
 *
 * Follows the same conventions as lib/watchlistStore.ts: a process-wide
 * singleton over lib/sqliteDb.ts's openSqliteDb, with the schema applied
 * through the versioned migration runner (lib/migrations/regionWaitlistMigrations.ts).
 *
 * Entries are keyed by (email, region) so the same person can register
 * interest for more than one region, while a repeat submission for the same
 * pair is a no-op that the route reports as "already on the list".
 */
import type Database from 'better-sqlite3';
import { openSqliteDb } from './sqliteDb';
import { regionWaitlistMigrations } from './migrations/regionWaitlistMigrations';

/** Maximum accepted length of a waitlist email address. */
export const WAITLIST_EMAIL_MAX_LENGTH = 254;

/** Maximum accepted length of a region label. */
export const WAITLIST_REGION_MAX_LENGTH = 64;

export interface RegionWaitlistEntry {
  id: number;
  email: string;
  region: string;
  createdAt: number;
}

interface RegionWaitlistRow {
  id: number;
  email: string;
  region: string;
  created_at: number;
}

function rowToEntry(row: RegionWaitlistRow): RegionWaitlistEntry {
  return {
    id: row.id,
    email: row.email,
    region: row.region,
    createdAt: row.created_at,
  };
}

/** Case-folds and trims an email so `A@B.com` and `a@b.com` are one entry. */
export function normalizeWaitlistEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Trims and case-folds a region label for consistent storage/grouping. */
export function normalizeWaitlistRegion(region: string): string {
  return region.trim().toLowerCase();
}

export class RegionWaitlistStore {
  private static _instance: RegionWaitlistStore | null = null;

  private db: Database.Database;

  private constructor(db: Database.Database) {
    this.db = db;
  }

  static getInstance(): RegionWaitlistStore {
    if (!RegionWaitlistStore._instance) {
      RegionWaitlistStore._instance = new RegionWaitlistStore(
        openSqliteDb(
          'region-waitlist.db',
          'REGION_WAITLIST_DB_PATH',
          regionWaitlistMigrations,
        ),
      );
    }
    return RegionWaitlistStore._instance;
  }

  /** Closes the DB connection and clears the singleton. Use ONLY in tests. */
  static resetInstance(): void {
    if (RegionWaitlistStore._instance) {
      RegionWaitlistStore._instance.db.close();
    }
    RegionWaitlistStore._instance = null;
  }

  /**
   * Records interest for (email, region). Returns `{ entry, created }` where
   * `created` is false when the pair was already on the list — the existing
   * row is returned unchanged in that case.
   */
  add(
    email: string,
    region: string,
  ): { entry: RegionWaitlistEntry; created: boolean } {
    const normalizedEmail = normalizeWaitlistEmail(email);
    const normalizedRegion = normalizeWaitlistRegion(region);

    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO region_waitlist (email, region, created_at)
         VALUES (@email, @region, @created_at)`,
      )
      .run({
        email: normalizedEmail,
        region: normalizedRegion,
        created_at: Date.now(),
      });

    const row = this.db
      .prepare('SELECT * FROM region_waitlist WHERE email = ? AND region = ?')
      .get(normalizedEmail, normalizedRegion) as RegionWaitlistRow;

    return { entry: rowToEntry(row), created: result.changes > 0 };
  }

  /** Total number of waitlist entries, optionally scoped to one region. */
  count(region?: string): number {
    if (region === undefined) {
      const row = this.db
        .prepare('SELECT COUNT(*) AS count FROM region_waitlist')
        .get() as { count: number };
      return row.count;
    }
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM region_waitlist WHERE region = ?')
      .get(normalizeWaitlistRegion(region)) as { count: number };
    return row.count;
  }
}
