import { fetchWithTimeout } from '@/lib/fetchWithRetry';
import type { RecordAuditEntryInput } from '@/lib/adminAuditClient';

/**
 * Durable two-phase audit capture for admin on-chain actions (issue #1813).
 *
 * Lifecycle:
 *   1. `beginAdminAudit` POSTs a `pending` row with an idempotency key
 *      BEFORE the signature is requested. If this fails the action is not
 *      started — an admin action must never go on-chain unaudited.
 *   2. After submission, `confirmAdminAudit` PATCHes the row to `submitted`
 *      with the tx hash. If that call fails it is persisted to the outbox
 *      (localStorage, survives reloads) and retried with exponential backoff
 *      until it succeeds. The server treats retries idempotently.
 *
 * Subscribers (the admin shell banner) are told how many confirms are still
 * outstanding so a failed write is always visible, never swallowed.
 */

export const OUTBOX_STORAGE_KEY = 'scoutoff:admin-audit-outbox';
export const OUTBOX_BASE_DELAY_MS = 2_000;
export const OUTBOX_MAX_DELAY_MS = 60_000;

export interface OutboxItem {
  idempotencyKey: string;
  status: 'submitted' | 'confirmed' | 'failed';
  txHash?: string;
  data?: Record<string, unknown>;
  attempts: number;
  nextAttemptAt: number;
}

type Listener = (pending: number) => void;

const listeners = new Set<Listener>();
let memoryFallback: OutboxItem[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let draining = false;

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readOutbox(): OutboxItem[] {
  const s = storage();
  if (!s) return memoryFallback;
  try {
    const parsed: unknown = JSON.parse(s.getItem(OUTBOX_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as OutboxItem[]) : [];
  } catch {
    return [];
  }
}

function writeOutbox(items: OutboxItem[]): void {
  const s = storage();
  if (s) {
    try {
      s.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(items));
    } catch {
      memoryFallback = items;
    }
  } else {
    memoryFallback = items;
  }
  listeners.forEach((l) => l(items.length));
}

export function subscribeOutbox(listener: Listener): () => void {
  listeners.add(listener);
  listener(readOutbox().length);
  return () => listeners.delete(listener);
}

export function newIdempotencyKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function backoffDelay(attempts: number): number {
  return Math.min(OUTBOX_BASE_DELAY_MS * 2 ** attempts, OUTBOX_MAX_DELAY_MS);
}

async function sendConfirm(item: OutboxItem): Promise<void> {
  const res = await fetchWithTimeout('/api/admin/audit-log', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      idempotencyKey: item.idempotencyKey,
      status: item.status,
      txHash: item.txHash,
      data: item.data,
    }),
  });
  if (!res.ok) throw new Error(`Audit confirm failed (${res.status})`);
}

/** Phase 1: record intent before signing. Throws if the write fails. */
export async function beginAdminAudit(
  input: Omit<RecordAuditEntryInput, 'status' | 'txHash'>,
): Promise<string> {
  const idempotencyKey = newIdempotencyKey();
  const res = await fetchWithTimeout('/api/admin/audit-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, status: 'pending', idempotencyKey }),
  });
  if (!res.ok) throw new Error('Failed to record audit log entry');
  return idempotencyKey;
}

/** Phase 2: confirm with the tx hash. Never throws; failures go to the outbox. */
export async function confirmAdminAudit(
  idempotencyKey: string,
  update: Pick<OutboxItem, 'status' | 'txHash' | 'data'>,
  now: number = Date.now(),
): Promise<boolean> {
  const item: OutboxItem = {
    idempotencyKey,
    ...update,
    attempts: 0,
    nextAttemptAt: now,
  };
  try {
    await sendConfirm(item);
    return true;
  } catch {
    item.attempts = 1;
    item.nextAttemptAt = now + backoffDelay(0);
    writeOutbox([
      ...readOutbox().filter((i) => i.idempotencyKey !== idempotencyKey),
      item,
    ]);
    scheduleDrain();
    return false;
  }
}

/** Retries every due outbox item once. Returns how many remain. */
export async function drainOutbox(now: number = Date.now()): Promise<number> {
  if (draining) return readOutbox().length;
  draining = true;
  try {
    const remaining: OutboxItem[] = [];
    for (const item of readOutbox()) {
      if (item.nextAttemptAt > now) {
        remaining.push(item);
        continue;
      }
      try {
        await sendConfirm(item);
      } catch {
        remaining.push({
          ...item,
          attempts: item.attempts + 1,
          nextAttemptAt: now + backoffDelay(item.attempts),
        });
      }
    }
    writeOutbox(remaining);
    return remaining.length;
  } finally {
    draining = false;
  }
}

export function scheduleDrain(): void {
  if (timer || typeof setTimeout === 'undefined') return;
  const items = readOutbox();
  if (items.length === 0) return;
  const soonest = Math.min(...items.map((i) => i.nextAttemptAt));
  timer = setTimeout(
    () => {
      timer = null;
      void drainOutbox().then(scheduleDrain);
    },
    Math.max(0, soonest - Date.now()),
  );
}

/**
 * Wraps one sensitive admin action: records `pending` intent, runs the
 * signing/submission callback, then confirms with the tx hash (or marks
 * `failed` if the callback throws, re-throwing to the caller).
 */
export async function runAuditedAdminAction(
  input: Omit<RecordAuditEntryInput, 'status' | 'txHash'>,
  signAndSubmit: () => Promise<string>,
): Promise<string> {
  const key = await beginAdminAudit(input);
  let txHash: string;
  try {
    txHash = await signAndSubmit();
  } catch (err) {
    await confirmAdminAudit(key, {
      status: 'failed',
      data: { error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }
  await confirmAdminAudit(key, { status: 'submitted', txHash });
  return txHash;
}

/** Test-only reset. */
export function __resetOutboxForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  draining = false;
  memoryFallback = [];
  listeners.clear();
  storage()?.removeItem(OUTBOX_STORAGE_KEY);
}
