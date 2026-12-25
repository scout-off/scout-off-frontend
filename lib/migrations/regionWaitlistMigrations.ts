import type { Migration } from '../sqliteMigrations';

/**
 * Schema for the "coming soon" region waitlist (issue #640).
 *
 * A single table: one row per (email, region) pair. The UNIQUE constraint
 * makes a repeat submission idempotent — the route reports "already on the
 * list" instead of creating a duplicate row.
 */
export const regionWaitlistMigrations: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS region_waitlist (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          email TEXT NOT NULL,
          region TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(email, region)
        );
        CREATE INDEX IF NOT EXISTS idx_region_waitlist_region ON region_waitlist(region);
      `);
    },
  },
];
