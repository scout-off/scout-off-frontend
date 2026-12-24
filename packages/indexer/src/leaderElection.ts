/**
 * leaderElection — picks exactly one polling replica out of N (issue #1319).
 *
 * Uses a session-level Postgres advisory lock (`pg_try_advisory_lock`) held
 * on a dedicated connection. Postgres releases the lock the moment that
 * connection dies, so when the leader process is killed a follower acquires
 * it on its next attempt — i.e. within one lease interval.
 *
 * The lease is renewed on every poll (`tick()`): the leader confirms it
 * still holds the lock, and the renewal must complete within `leaseMs`. Any
 * failure or timeout means the lock may be gone, so the replica steps down
 * immediately (and drops its connection so the lock is certainly released)
 * rather than risk two replicas polling at once.
 */
import type { PgPool, PgPoolClient } from './db/pgEventStore';

/** Arbitrary but fixed 64-bit key; override to run several indexers on one DB. */
export const DEFAULT_LEADER_LOCK_KEY = 7_319_001;

export interface LeaderElectorOptions {
  lockKey?: number;
  /** Max time a lock acquire/renew may take before the replica steps down. */
  leaseMs: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`leader lease renewal timed out after ${ms}ms`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export class LeaderElector {
  private client: PgPoolClient | null = null;
  private leader = false;
  private readonly lockKey: number;
  private readonly leaseMs: number;

  constructor(
    private readonly pool: PgPool,
    options: LeaderElectorOptions,
  ) {
    this.lockKey = options.lockKey ?? DEFAULT_LEADER_LOCK_KEY;
    this.leaseMs = options.leaseMs;
  }

  get isLeader(): boolean {
    return this.leader;
  }

  /**
   * Acquires (follower) or renews (leader) the lock. Returns whether this
   * replica is the leader for the coming poll cycle.
   */
  async tick(): Promise<boolean> {
    try {
      if (!this.client) {
        const client = await withTimeout(this.pool.connect(), this.leaseMs);
        // A dropped lock connection must demote us, not crash the process.
        client.on?.('error', () => this.dropConnection());
        this.client = client;
      }
      const client = this.client;
      if (this.leader) {
        const { rows } = await withTimeout(
          client.query(
            `SELECT EXISTS (
               SELECT 1 FROM pg_locks
               WHERE locktype = 'advisory' AND granted
                 AND pid = pg_backend_pid() AND objsubid = 1
                 AND ((classid::bigint << 32) | objid::bigint) = $1
             ) AS held`,
            [this.lockKey],
          ),
          this.leaseMs,
        );
        this.leader = rows[0]?.held === true;
      } else {
        const { rows } = await withTimeout(
          client.query('SELECT pg_try_advisory_lock($1) AS acquired', [
            this.lockKey,
          ]),
          this.leaseMs,
        );
        this.leader = rows[0]?.acquired === true;
      }
    } catch {
      this.dropConnection();
    }
    return this.leader;
  }

  /** Releases the lock (graceful shutdown) so a follower can take over at once. */
  async release(): Promise<void> {
    if (this.client && this.leader) {
      await this.client
        .query('SELECT pg_advisory_unlock($1)', [this.lockKey])
        .catch(() => undefined);
    }
    this.leader = false;
    this.client?.release();
    this.client = null;
  }

  private dropConnection(): void {
    this.leader = false;
    // Destroy (not just return to the pool) so Postgres ends the session
    // and releases any advisory lock it may still hold.
    this.client?.release(true);
    this.client = null;
  }
}

/**
 * Exclusive writer lease used by offline tooling (re-index / backfill).
 *
 * It takes the *same* advisory lock key as the live poller, so a reindex job
 * and a polling replica can never write at the same time: whichever grabs the
 * lock first wins, and the other observes `acquired: false` and must wait or
 * abort. The lock is held on a dedicated connection that is destroyed on
 * release, so a crashed process releases it as soon as Postgres notices the
 * dead session.
 */
export interface WriterLease {
  /** True while this handle still holds the advisory lock. */
  readonly held: boolean;
  /** Confirms the lock is still held (and renews the keepalive timer). */
  renew(): Promise<boolean>;
  /** Releases the lock and closes the dedicated connection. */
  release(): Promise<void>;
}

export interface AcquireWriterLeaseOptions {
  lockKey?: number;
  /** How long a single acquire/renew query may take. */
  leaseMs?: number;
  /** Interval for the background keepalive; 0 disables it. Defaults to leaseMs / 3. */
  keepaliveMs?: number;
  /** Called when the lease is lost (keepalive failure or connection drop). */
  onLost?: (reason: Error) => void;
}

/**
 * Tries to take the writer lock once. Returns `null` when another replica
 * (live poller or another reindex job) currently holds it.
 */
export async function tryAcquireWriterLease(
  pool: PgPool,
  options: AcquireWriterLeaseOptions = {},
): Promise<WriterLease | null> {
  const lockKey = options.lockKey ?? DEFAULT_LEADER_LOCK_KEY;
  const leaseMs = options.leaseMs ?? 5_000;
  const keepaliveMs =
    options.keepaliveMs ?? (leaseMs > 0 ? Math.floor(leaseMs / 3) : 0);

  const client = await withTimeout(pool.connect(), leaseMs);
  let held = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopKeepalive = (): void => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const destroy = (): void => {
    stopKeepalive();
    held = false;
    // Destroy (not just return to the pool) so Postgres ends the session
    // and releases the advisory lock immediately.
    client.release(true);
  };

  const checkHeld = async (): Promise<boolean> => {
    const { rows } = await withTimeout(
      client.query(
        `SELECT EXISTS (
           SELECT 1 FROM pg_locks
           WHERE locktype = 'advisory' AND granted
             AND pid = pg_backend_pid() AND objsubid = 1
             AND ((classid::bigint << 32) | objid::bigint) = $1
         ) AS held`,
        [lockKey],
      ),
      leaseMs,
    );
    return rows[0]?.held === true;
  };

  try {
    const { rows } = await withTimeout(
      client.query('SELECT pg_try_advisory_lock($1) AS acquired', [lockKey]),
      leaseMs,
    );
    held = rows[0]?.acquired === true;
  } catch (err) {
    destroy();
    throw err;
  }

  if (!held) {
    // Someone else is the writer; hand the connection back untouched.
    client.release();
    return null;
  }

  // A dropped lock connection must demote us, not crash the process.
  client.on?.('error', () => {
    const err = new Error('writer lease connection lost');
    destroy();
    options.onLost?.(err);
  });

  const lease: WriterLease = {
    get held() {
      return held;
    },
    async renew(): Promise<boolean> {
      if (!held) return false;
      try {
        held = await checkHeld();
      } catch {
        held = false;
      }
      if (!held) {
        const err = new Error('writer lease lost');
        destroy();
        options.onLost?.(err);
      }
      return held;
    },
    async release(): Promise<void> {
      if (held) {
        await withTimeout(
          client.query('SELECT pg_advisory_unlock($1)', [lockKey]),
          leaseMs,
        ).catch(() => undefined);
      }
      destroy();
    },
  };

  if (keepaliveMs > 0) {
    timer = setInterval(() => {
      void lease.renew();
    }, keepaliveMs);
    // Do not keep the process alive solely for the keepalive timer.
    timer.unref?.();
  }

  return lease;
}

/**
 * Polls for the writer lock until it is free or `timeoutMs` elapses.
 * Returns `null` on timeout so callers can fail fast with a clear message.
 */
export async function acquireWriterLease(
  pool: PgPool,
  options: AcquireWriterLeaseOptions & {
    timeoutMs?: number;
    pollIntervalMs?: number;
  } = {},
): Promise<WriterLease | null> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const lease = await tryAcquireWriterLease(pool, options);
    if (lease) return lease;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

/**
 * Reports whether some replica currently holds the writer lock. Useful for
 * the reindex CLI to explain *why* it cannot start.
 */
export async function isWriterLockHeld(
  pool: PgPool,
  lockKey: number = DEFAULT_LEADER_LOCK_KEY,
): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
       WHERE locktype = 'advisory' AND granted
         AND objsubid = 1
         AND ((classid::bigint << 32) | objid::bigint) = $1
     ) AS held`,
    [lockKey],
  );
  return rows[0]?.held === true;
}
