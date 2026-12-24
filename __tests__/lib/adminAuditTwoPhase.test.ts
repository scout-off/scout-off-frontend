/**
 * @jest-environment node
 */
import { AdminAuditStore } from '@/lib/adminAuditStore';
import {
  reconcileStalePending,
  PENDING_STALE_SECONDS,
} from '@/lib/adminAuditPending';

let store: AdminAuditStore;
const base = {
  actionType: 'pause' as const,
  adminWallet: 'GADMIN',
  status: 'pending' as const,
  timestamp: 1_700_000_000,
};

beforeEach(() => {
  AdminAuditStore.resetInstance();
  store = AdminAuditStore.getInstance(':memory:');
});
afterEach(() => AdminAuditStore.resetInstance());

describe('two-phase admin audit entries (#1813)', () => {
  it('idempotent insert never duplicates a row', () => {
    const a = store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-00000001',
    });
    const b = store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-00000001',
    });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.entry.id).toBe(a.entry.id);
    expect(store.getEntries().entries).toHaveLength(1);
  });

  it('pending → submitted with tx hash, retry-safe', () => {
    store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-00000002',
    });
    const once = store.updateByIdempotencyKey('key-00000002', 'GADMIN', {
      status: 'submitted',
      txHash: 'abc',
    });
    const twice = store.updateByIdempotencyKey('key-00000002', 'GADMIN', {
      status: 'submitted',
      txHash: 'abc',
    });
    expect(once).toMatchObject({
      status: 'submitted',
      txHash: 'abc',
      idempotencyKey: 'key-00000002',
    });
    expect(twice).toEqual(once);
  });

  it('only the creating wallet can confirm', () => {
    store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-00000003',
    });
    expect(
      store.updateByIdempotencyKey('key-00000003', 'GOTHER', {
        status: 'submitted',
      }),
    ).toBeNull();
    expect(
      store.updateByIdempotencyKey('missing-key', 'GADMIN', {
        status: 'submitted',
      }),
    ).toBeNull();
  });

  it('pending rows are excluded from the reconcile replay', () => {
    store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-00000004',
    });
    expect(store.getAllByActionTypeOldestFirst(['pause'])).toHaveLength(0);
    store.updateByIdempotencyKey('key-00000004', 'GADMIN', {
      status: 'submitted',
      txHash: 'h',
    });
    expect(store.getAllByActionTypeOldestFirst(['pause'])).toHaveLength(1);
  });

  it('reconcile flags stale unconfirmed pending entries only', () => {
    const now = base.timestamp + PENDING_STALE_SECONDS + 60;
    store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-stale-01',
    });
    store.insertOrGetByIdempotencyKey({
      ...base,
      timestamp: now - 10,
      idempotencyKey: 'key-fresh-01',
    });
    store.insertOrGetByIdempotencyKey({
      ...base,
      idempotencyKey: 'key-done-001',
    });
    store.updateByIdempotencyKey('key-done-001', 'GADMIN', {
      status: 'submitted',
      txHash: 'h',
    });
    const mismatches = reconcileStalePending(store, now);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toMatchObject({
      actionType: 'pause',
      kind: 'unconfirmed_pending_entry',
    });
  });

  it('legacy single-phase inserts still work without a key', () => {
    const e = store.insertEntry({ ...base, status: 'submitted', txHash: 't' });
    expect(e.idempotencyKey).toBeNull();
  });
});
