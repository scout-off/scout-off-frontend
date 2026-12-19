/**
 * ledgerTracker — tracks the last indexed ledger sequence, the latest
 * network ledger for lag computation, and any detected retention-window gaps
 * (issue #1827).
 */

interface LedgerInfo {
  lastLedger: number;
  timestamp: number; // Unix ms of last update
  networkLedger: number; // Latest ledger seen on-chain (0 = unknown)
}

export type LedgerGapStatus = 'open' | 'backfilling' | 'closed';

/**
 * A ledger range skipped because the poller's cursor fell behind the Soroban
 * RPC node's event retention window. Matches the shape exposed by
 * `app/api/indexer/health/route.ts` (`IndexerGap`).
 */
export interface LedgerGap {
  gap_start: number;
  gap_end: number;
  status: LedgerGapStatus;
  detectedAt?: number;
  resolvedAt?: number | null;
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

/** Recorded retention-window gaps keyed by `${gap_start}:${gap_end}`. */
const gaps = new Map<string, LedgerGap>();

function gapKey(gapStart: number, gapEnd: number): string {
  return `${gapStart}:${gapEnd}`;
}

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

/**
 * Records a retention-window gap `[gapStart, gapEnd]` (issue #1827).
 * Re-recording an existing closed gap re-opens it; existing open/backfilling
 * gaps keep their current state.
 */
export function recordLedgerGap(
  gapStart: number,
  gapEnd: number,
  detectedAt = Date.now(),
): LedgerGap {
  const key = gapKey(gapStart, gapEnd);
  const existing = gaps.get(key);
  if (existing && existing.status !== 'closed') {
    return { ...existing };
  }
  const entry: LedgerGap = {
    gap_start: gapStart,
    gap_end: gapEnd,
    status: 'open',
    detectedAt,
    resolvedAt: null,
  };
  gaps.set(key, entry);
  return { ...entry };
}

/** Updates the lifecycle status of a tracked retention gap. */
export function updateLedgerGapStatus(
  gapStart: number,
  gapEnd: number,
  status: LedgerGapStatus,
  resolvedAt: number | null = status === 'closed' ? Date.now() : null,
): LedgerGap | null {
  const key = gapKey(gapStart, gapEnd);
  const existing = gaps.get(key);
  if (!existing) {
    const entry: LedgerGap = {
      gap_start: gapStart,
      gap_end: gapEnd,
      status,
      detectedAt: Date.now(),
      resolvedAt,
    };
    gaps.set(key, entry);
    return { ...entry };
  }
  existing.status = status;
  existing.resolvedAt = resolvedAt;
  return { ...existing };
}

/** Replaces the tracked gap set (e.g. when hydrating from durable storage on boot). */
export function setLedgerGaps(entries: LedgerGap[]): void {
  gaps.clear();
  for (const entry of entries) {
    gaps.set(gapKey(entry.gap_start, entry.gap_end), { ...entry });
  }
}

/** Returns all recorded gaps sorted by gap_start ascending. */
export function getLedgerGaps(): LedgerGap[] {
  return Array.from(gaps.values())
    .map((g) => ({ ...g }))
    .sort((a, b) => a.gap_start - b.gap_start || a.gap_end - b.gap_end);
}

/** Returns gaps that have not yet been fully backfilled (`open` or `backfilling`). */
export function getOpenLedgerGaps(): LedgerGap[] {
  return getLedgerGaps().filter((g) => g.status !== 'closed');
}

/**
 * Total number of ledgers spanned by unresolved (`open` or `backfilling`) gaps.
 * Drives the `indexer_ledger_gap_size` Prometheus gauge and health status.
 */
export function getLedgerGapSize(
  entries: LedgerGap[] = getLedgerGaps(),
): number {
  let total = 0;
  for (const g of entries) {
    if (g.status === 'closed') continue;
    if (g.gap_end >= g.gap_start) {
      total += Math.max(1, g.gap_end - g.gap_start);
    }
  }
  return total;
}

/** Clears all tracked gaps. Use ONLY in tests. */
export function clearLedgerGaps(): void {
  gaps.clear();
}

/** Resets ledger state. Use ONLY in tests. */
export function resetLedgerState(): void {
  state.lastLedger = 0;
  state.timestamp = 0;
  state.networkLedger = 0;
  role = 'leader';
  gaps.clear();
}
