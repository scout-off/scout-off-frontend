/**
 * adminAuditStore — SQLite-backed persistence for the admin audit log
 * (issue #670). Every admin action recorded by the admin panel
 * (validator add/remove, fee withdrawal, pause/unpause) is written here via
 * POST /api/admin/audit-log, and read back for the audit view and for
 * reconciliation (GET /api/admin/audit-log/reconcile).
 *
 * DB bootstrap and schema are shared via lib/sqliteDb.ts's openSqliteDb,
 * with schema applied through lib/sqliteMigrations.ts's versioned migration
 * runner (see lib/migrations/adminAuditMigrations.ts) rather than a bare
 * `CREATE TABLE IF NOT EXISTS` — a process-wide singleton and keyset
 * pagination rather than OFFSET otherwise unchanged.
 *
 * Multisig admin support (issue #1677): when an admin operation is submitted
 * by a multisig account, the audit entry records every co-signer that
 * contributed a signature via the optional `signers` field (persisted inside
 * the `data` JSON blob, so no schema migration is required).
 */
import type Database from 'better-sqlite3';
import { openSqliteDb } from './sqliteDb';
import { adminAuditMigrations } from './migrations/adminAuditMigrations';
import type {
  AdminAuditEntry,
  AdminAuditQueryFilter,
  AdminAuditQueryResult,
  AdminAuditStatus,
} from './adminAudit';
import type { AdminAuditActionType } from './adminAudit';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface AuditRow {
  id: number;
  action_type: string;
  admin_wallet: string;
  target: string | null;
  amount_stroops: number | null;
  tx_hash: string | null;
  status: string;
  timestamp: number;
  data: string;
  idempotency_key?: string | null;
}

function rowToEntry(row: AuditRow): AdminAuditEntry {
  return {
    id: row.id,
    actionType: row.action_type as AdminAuditActionType,
    adminWallet: row.admin_wallet,
    target: row.target,
    amountStroops: row.amount_stroops,
    txHash: row.tx_hash,
    status: row.status as AdminAuditStatus,
    timestamp: row.timestamp,
    data: JSON.parse(row.data),
    idempotencyKey: row.idempotency_key ?? null,
  };
}

export interface NewAdminAuditEntry {
  actionType: AdminAuditActionType;
  adminWallet: string;
  target?: string | null;
  amountStroops?: number | null;
  txHash?: string | null;
  status: AdminAuditStatus;
  timestamp: number;
  data?: Record<string, unknown>;
  /**
   * Every signer (public key) that contributed a signature to a multisig
   * admin transaction (issue #1677). Persisted inside `data.signers` so the
   * audit log can prove which co-signers authorized the operation.
   */
  signers?: string[];
  /** Issue #1813: makes the insert idempotent (see insertOrGetByIdempotencyKey). */
  idempotencyKey?: string | null;
}

export class AdminAuditStore {
  private static _instance: AdminAuditStore | null = null;

  private db: Database.Database;

  private constructor(db: Database.Database) {
    this.db = db;
  }

  /** Returns the process-wide singleton, matching EventStore's pattern. */
  static getInstance(dbPath?: string): AdminAuditStore {
    if (!AdminAuditStore._instance) {
      const db = openSqliteDb(
        'admin-audit.db',
        'ADMIN_AUDIT_DB_PATH',
        adminAuditMigrations,
        dbPath,
      );
      AdminAuditStore._instance = new AdminAuditStore(db);
    }
    return AdminAuditStore._instance;
  }

  /** Closes the DB connection and clears the singleton. Use ONLY in tests. */
  static resetInstance(): void {
    if (AdminAuditStore._instance) {
      AdminAuditStore._instance.db.close();
    }
    AdminAuditStore._instance = null;
  }

  insertEntry(entry: NewAdminAuditEntry): AdminAuditEntry {
    const data: Record<string, unknown> = { ...(entry.data ?? {}) };
    if (entry.signers && entry.signers.length > 0) {
      data.signers = entry.signers;
    }

    const result = this.db
      .prepare(
        `INSERT INTO admin_audit_log
           (action_type, admin_wallet, target, amount_stroops, tx_hash, status, timestamp, data, inserted_at, idempotency_key)
         VALUES (@action_type, @admin_wallet, @target, @amount_stroops, @tx_hash, @status, @timestamp, @data, @inserted_at, @idempotency_key)`,
      )
      .run({
        action_type: entry.actionType,
        admin_wallet: entry.adminWallet,
        target: entry.target ?? null,
        amount_stroops: entry.amountStroops ?? null,
        tx_hash: entry.txHash ?? null,
        status: entry.status,
        timestamp: entry.timestamp,
        data: JSON.stringify(data),
        inserted_at: Date.now(),
        idempotency_key: entry.idempotencyKey ?? null,
      });

    const row = this.db
      .prepare('SELECT * FROM admin_audit_log WHERE id = ?')
      .get(result.lastInsertRowid) as AuditRow;
    return rowToEntry(row);
  }

  /** Looks up an entry by its client idempotency key (issue #1813). */
  getByIdempotencyKey(key: string): AdminAuditEntry | null {
    const row = this.db
      .prepare('SELECT * FROM admin_audit_log WHERE idempotency_key = ?')
      .get(key) as AuditRow | undefined;
    return row ? rowToEntry(row) : null;
  }

  /**
   * Idempotent insert (issue #1813): if a row with the same idempotency key
   * already exists it is returned unchanged, so a retried POST never writes a
   * duplicate. `created` tells the caller which case happened.
   */
  insertOrGetByIdempotencyKey(
    entry: NewAdminAuditEntry & { idempotencyKey: string },
  ): { entry: AdminAuditEntry; created: boolean } {
    const existing = this.getByIdempotencyKey(entry.idempotencyKey);
    if (existing) return { entry: existing, created: false };
    try {
      return { entry: this.insertEntry(entry), created: true };
    } catch (err) {
      // Lost a race with a concurrent retry: the unique index rejected us.
      const raced = this.getByIdempotencyKey(entry.idempotencyKey);
      if (raced) return { entry: raced, created: false };
      throw err;
    }
  }

  /**
   * Transitions a two-phase entry (e.g. pending -> submitted with txHash).
   * Only the wallet that created the row may update it. Re-applying the same
   * update is a no-op, so confirm retries are safe. Returns null when no row
   * matches the key + wallet.
   */
  updateByIdempotencyKey(
    key: string,
    adminWallet: string,
    update: {
      status: AdminAuditStatus;
      txHash?: string | null;
      data?: Record<string, unknown>;
    },
  ): AdminAuditEntry | null {
    const existing = this.getByIdempotencyKey(key);
    if (!existing || existing.adminWallet !== adminWallet) return null;
    const data = { ...existing.data, ...(update.data ?? {}) };
    this.db
      .prepare(
        `UPDATE admin_audit_log
            SET status = @status,
                tx_hash = COALESCE(@tx_hash, tx_hash),
                data = @data
          WHERE idempotency_key = @key`,
      )
      .run({
        status: update.status,
        tx_hash: update.txHash ?? null,
        data: JSON.stringify(data),
        key,
      });
    return this.getByIdempotencyKey(key);
  }

  /** `pending` rows older than `olderThan` (unix seconds) — never confirmed. */
  getStalePending(olderThan: number): AdminAuditEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_audit_log
          WHERE status = 'pending' AND timestamp < ?
          ORDER BY timestamp ASC`,
      )
      .all(olderThan) as AuditRow[];
    return rows.map(rowToEntry);
  }

  getEntries(filter: AdminAuditQueryFilter = {}): AdminAuditQueryResult {
    const limit = Math.min(filter.limit ?? DEFAULT_LIMIT, MAX_LIMIT);

    const clauses: string[] = [];
    const params: Record<string, unknown> = { limit: limit + 1 };

    if (filter.actionType) {
      clauses.push('action_type = @actionType');
      params.actionType = filter.actionType;
    }
    if (filter.from !== undefined) {
      clauses.push('timestamp >= @from');
      params.from = filter.from;
    }
    if (filter.to !== undefined) {
      clauses.push('timestamp <= @to');
      params.to = filter.to;
    }
    if (filter.before !== undefined) {
      clauses.push('id < @before');
      params.before = filter.before;
    }
    if (filter.dataUserId !== undefined) {
      clauses.push("json_extract(data, '$.userId') = @dataUserId");
      params.dataUserId = filter.dataUserId;
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_audit_log ${where} ORDER BY id DESC LIMIT @limit`,
      )
      .all(params) as AuditRow[];

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    return {
      entries: page.map(rowToEntry),
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  /**
   * Redaction placeholder written into `admin_wallet`/`target` by
   * {@link anonymizeWallet}. Kept as a stable, greppable constant (rather
   * than e.g. deriving one from the wallet itself) so a redacted row is
   * unambiguously distinguishable from a real wallet address in the UI and
   * in `data`/CSV exports of the log.
   */
  static readonly REDACTED_WALLET_PLACEHOLDER = '[deleted-user]';

  /**
   * Anonymizes every audit entry that references `wallet`, in either the
   * `admin_wallet` (who performed the action) or `target` (e.g. a validator
   * address added/removed) column — used by the data-deletion cascade (see
   * app/api/data-deletion/request/route.ts).
   *
   * The row itself is NOT deleted: the audit log exists to prove what
   * privileged action was taken, by whom, and when (issue #670), and that
   * integrity/accountability need outlives any one wallet's deletion
   * request — matching DataDeletionModal's own on-chain/off-chain framing,
   * where a small class of records must be retained rather than purged.
   * Only the wallet reference is replaced with
   * {@link AdminAuditStore.REDACTED_WALLET_PLACEHOLDER}; action type,
   * amount, tx hash, status, and timestamp are left intact.
   *
   * Returns the number of rows touched (a row matching in both columns
   * counts once).
   */
  anonymizeWallet(wallet: string): number {
    const result = this.db
      .prepare(
        `UPDATE admin_audit_log
         SET admin_wallet = CASE WHEN admin_wallet = @wallet THEN @placeholder ELSE admin_wallet END,
             target = CASE WHEN target = @wallet THEN @placeholder ELSE target END
         WHERE admin_wallet = @wallet OR target = @wallet`,
      )
      .run({
        wallet,
        placeholder: AdminAuditStore.REDACTED_WALLET_PLACEHOLDER,
      });
    return result.changes;
  }

  /** All entries for a given action type, oldest first — used by reconciliation to replay state. */
  // `pending` (pre-sign intent) and `failed` (rejected or errored) rows from
  // issue #1813 never took effect, so reconciliation must not replay them.
  getAllByActionTypeOldestFirst(
    actionTypes: AdminAuditActionType[],
  ): AdminAuditEntry[] {
    if (actionTypes.length === 0) return [];
    const placeholders = actionTypes.map((_, i) => `@t${i}`).join(', ');
    const params: Record<string, unknown> = {};
    actionTypes.forEach((t, i) => (params[`t${i}`] = t));

    const rows = this.db
      .prepare(
        `SELECT * FROM admin_audit_log WHERE action_type IN (${placeholders}) AND status NOT IN ('pending', 'failed') ORDER BY timestamp ASC, id ASC`,
      )
      .all(params) as AuditRow[];
    return rows.map(rowToEntry);
  }

  close(): void {
    this.db.close();
  }
}
