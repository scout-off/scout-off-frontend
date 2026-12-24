import { NextRequest } from 'next/server';
import { requireAdminWallet } from '@/lib/adminAuth';
import { AdminAuditStore } from '@/lib/adminAuditStore';
import { isAdminAuditActionType, isAdminAuditStatus } from '@/lib/adminAudit';
import { createRequestLogger } from '@/lib/logger';
import { privateJson } from '@/lib/httpResponses';

export const runtime = 'nodejs';

/**
 * GET /api/admin/audit-log?actionType=&from=&to=&before=&limit=
 *
 * Lists recorded admin actions (validator add/remove, fee withdrawal,
 * pause/unpause), filterable by action type and time range — the
 * "searchable ... audit view" acceptance criterion for issue #670. See
 * docs/admin-audit-log.md for the full design, including how this relates
 * to reconciliation at /api/admin/audit-log/reconcile.
 */
export async function GET(req: NextRequest) {
  const admin = requireAdminWallet(req);
  if (!admin) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const log = createRequestLogger(req);
  const params = req.nextUrl.searchParams;

  const actionTypeParam = params.get('actionType');
  if (actionTypeParam !== null && !isAdminAuditActionType(actionTypeParam)) {
    return privateJson(
      { error: `Unknown actionType: ${actionTypeParam}` },
      { status: 400 },
    );
  }

  const parseIntParam = (name: string): number | undefined => {
    const raw = params.get(name);
    if (raw === null) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };

  try {
    const store = AdminAuditStore.getInstance();
    const result = store.getEntries({
      actionType: actionTypeParam ?? undefined,
      from: parseIntParam('from'),
      to: parseIntParam('to'),
      before: parseIntParam('before'),
      limit: parseIntParam('limit'),
    });
    return privateJson(result);
  } catch (err) {
    log.error('Failed to query admin audit log', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson({ error: 'Failed to load audit log' }, { status: 500 });
  }
}

/**
 * POST /api/admin/audit-log
 *
 * Records one admin action. Called by the admin panel immediately after an
 * action is signed and submitted (see app/[locale]/admin/page.tsx's
 * execAction) — this is the *frontend-originated* half of the audit trail.
 * The other half (on-chain truth, which also captures actions taken outside
 * the frontend e.g. via the Soroban CLI) is read directly from the contract
 * / the indexer at reconcile time, not recorded here.
 */
export async function POST(req: NextRequest) {
  const admin = requireAdminWallet(req);
  if (!admin) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const log = createRequestLogger(req);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return privateJson({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const {
    actionType,
    target,
    amountStroops,
    txHash,
    status,
    data,
    idempotencyKey,
  } = body as Record<string, unknown>;

  if (!isAdminAuditActionType(actionType)) {
    return privateJson(
      { error: `actionType must be one of the known admin action types` },
      { status: 400 },
    );
  }
  if (!isAdminAuditStatus(status)) {
    return privateJson(
      {
        error:
          'status must be "pending", "submitted", "confirmed", or "failed"',
      },
      { status: 400 },
    );
  }
  if (idempotencyKey !== undefined && !isValidIdempotencyKey(idempotencyKey)) {
    return privateJson(
      { error: 'idempotencyKey must be 8-128 chars of [A-Za-z0-9_-]' },
      { status: 400 },
    );
  }
  if (status === 'pending' && idempotencyKey === undefined) {
    return privateJson(
      { error: 'pending entries require an idempotencyKey' },
      { status: 400 },
    );
  }

  try {
    const store = AdminAuditStore.getInstance();
    const fields = {
      actionType,
      adminWallet: admin,
      target: typeof target === 'string' ? target : null,
      amountStroops: typeof amountStroops === 'number' ? amountStroops : null,
      txHash: typeof txHash === 'string' ? txHash : null,
      status,
      timestamp: Math.floor(Date.now() / 1000),
      data:
        data && typeof data === 'object'
          ? (data as Record<string, unknown>)
          : {},
    };
    if (typeof idempotencyKey === 'string') {
      // Issue #1813: retried writes return the original row, never a duplicate.
      const { entry, created } = store.insertOrGetByIdempotencyKey({
        ...fields,
        idempotencyKey,
      });
      if (entry.adminWallet !== admin) {
        return privateJson(
          { error: 'Idempotency key conflict' },
          { status: 409 },
        );
      }
      return privateJson(entry, { status: created ? 201 : 200 });
    }
    const entry = store.insertEntry(fields);
    return privateJson(entry, { status: 201 });
  } catch (err) {
    log.error('Failed to record admin audit log entry', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      { error: 'Failed to record audit log entry' },
      { status: 500 },
    );
  }
}

function isValidIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

/**
 * PATCH /api/admin/audit-log
 *
 * Second phase of a two-phase audit entry (issue #1813): moves a `pending`
 * row (written before signing) to `submitted` / `confirmed` / `failed` and
 * attaches the tx hash. Idempotent — replaying the same body is harmless, so
 * the client outbox can retry it freely. Body: `{ idempotencyKey, status,
 * txHash?, data? }`.
 */
export async function PATCH(req: NextRequest) {
  const admin = requireAdminWallet(req);
  if (!admin) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const log = createRequestLogger(req);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return privateJson({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const { idempotencyKey, status, txHash, data } = body as Record<
    string,
    unknown
  >;
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return privateJson(
      { error: 'idempotencyKey is required' },
      { status: 400 },
    );
  }
  if (!isAdminAuditStatus(status) || status === 'pending') {
    return privateJson(
      { error: 'status must be "submitted", "confirmed", or "failed"' },
      { status: 400 },
    );
  }

  try {
    const entry = AdminAuditStore.getInstance().updateByIdempotencyKey(
      idempotencyKey,
      admin,
      {
        status,
        txHash: typeof txHash === 'string' ? txHash : null,
        data:
          data && typeof data === 'object'
            ? (data as Record<string, unknown>)
            : undefined,
      },
    );
    if (!entry) {
      return privateJson({ error: 'Audit entry not found' }, { status: 404 });
    }
    return privateJson(entry);
  } catch (err) {
    log.error('Failed to confirm admin audit log entry', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      { error: 'Failed to confirm audit log entry' },
      { status: 500 },
    );
  }
}
