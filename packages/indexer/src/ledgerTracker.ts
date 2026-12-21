/**
 * ledgerTracker — tracks the last indexed ledger sequence and the latest
 * network ledger for lag computation.
 *
 * Also records ledger gaps detected when the cursor falls outside the RPC
 * retention window (issue #1827). A gap means history is incomplete; features
 * that depend on event completeness (e.g. contact access proofs) must treat a
 * present open gap as "unknown" rather than "not paid".
 */

interface LedgerInfo {
  lastLedger: number;
  timestamp: number; // Unix ms of last update
  networkLedger: number; // Latest ledger seen on-chain (0 = unknown)
}

export interface LedgerGap {
  /** First missing ledger (inclusive). */
  from: number;
  /** Last missing ledger (inclusive). */
  to: number;
  /** Unix ms when the gap was first recorded. */
  detectedAt: number;
  /** Whether a backfill is in progress. */
  status: 'open' | 'backfilling' | 'closed';
}

/** In-process gap registry. Reset on startup; persisted callers may also store in DB. */
const gaps: LedgerGap[] = [];

/**
 * Records a new open gap.  Called by the event poller when it detects the
 * cursor is before the RPC's oldest available ledger (issue #1827).
 */
export function recordLedgerGap(from: number, to: number): void {
  // Avoid duplicate open entries for the same range.
  const existing = gaps.find((g) => g.from === from && g.to === to);
  if (existing) return;
  gaps.push({ from, to, detectedAt: Date.now(), status: 'open' });
}

/**
 * Returns a shallow copy of all known gaps (open, backfilling, and closed).
 */
export function getLedgerGaps(): LedgerGap[] {
  return gaps.map((g) => ({ ...g }));
}

/**
 * Returns true when any gap is open or being backfilled — history is not
 * fully continuous.  Features that depend on complete history MUST check
 * this before treating absence of an event as proof of non-payment.
 */
export function hasOpenGap(): boolean {
  return gaps.some((g) => g.status !== 'closed');
}

/**
 * Marks a gap as closed after a successful backfill.
 */
export function closeLedgerGap(from: number, to: number): void {
  const gap = gaps.find((g) => g.from === from && g.to === to);
  if (gap) gap.status = 'closed';
}

/**
 * Marks a gap as currently being backfilled.
 */
export function markGapBackfilling(from: number, to: number): void {
  const gap = gaps.find((g) => g.from === from && g.to === to);
  if (gap) gap.status = 'backfilling';
}

/** Resets gap state. Use ONLY in tests. */
export function resetGapState(): void {
  gaps.length = 0;
}

/**
 * Replica role (issue #1319). A single-replica (SQLite) deployment is
 * always the leader; with Postgres only the advisory-lock holder is.
 */
export type ReplicaRole = 'leader' | 'follower';

let role: ReplicaRole = 'leader';

export function setRole(next: ReplicaRole): void {
  role = next;
}

export function getRole(): ReplicaRole {
  return role;
}

const state: LedgerInfo = {
  lastLedger: 0,
  timestamp: 0,
  networkLedger: 0,
};

export function updateLastLedger(sequence: number): void {
  state.lastLedger = sequence;
  state.timestamp = Date.now();
}

export function updateNetworkLedger(sequence: number): void {
  state.networkLedger = sequence;
}

export function getLastLedgerInfo(): LedgerInfo {
  return { ...state };
}

/** Returns networkLedger - lastLedger (0 if either is unknown). */
export function getLedgerLag(): number {
  if (state.networkLedger === 0 || state.lastLedger === 0) return 0;
  return Math.max(0, state.networkLedger - state.lastLedger);
}

/** Resets ledger state. Use ONLY in tests. */
export function resetLedgerState(): void {
  state.lastLedger = 0;
  state.timestamp = 0;
  state.networkLedger = 0;
  role = 'leader';
  resetGapState();
}
