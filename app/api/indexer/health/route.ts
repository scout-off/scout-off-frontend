import { NextRequest, NextResponse } from 'next/server';
import { outboundHeaders } from '@/lib/requestContext';
import { withRouteTelemetry } from '@/lib/telemetry';

// Public, read-only freshness probe for indexer-backed views (see #1357).
// Proxies the indexer's own /health server-side (like app/api/admin/health)
// but exposes only the fields DataFreshnessBadge and the history-gap banner
// need.
//
// Uses INDEXER_API_URL_INTERNAL (server-only) so the internal indexer address
// is not inlined into the client bundle (#1492). Falls back to the deprecated
// NEXT_PUBLIC_INDEXER_API_URL for deployments that haven't set the new var.

const FETCH_TIMEOUT_MS = 5000;

export const dynamic = 'force-dynamic';

export interface IndexerGap {
  gap_start: number;
  gap_end: number;
  status: 'open' | 'backfilling' | 'closed';
}

export interface IndexerFreshness {
  status?: 'starting' | 'ok' | 'degraded' | 'unhealthy';
  reason?: string | null;
  lastLedger: number | null;
  lastUpdated: number | null;
  ledgerLag: number | null;
  /** Ledger ranges the indexer has not (fully) ingested yet. */
  gaps?: IndexerGap[];
  /** Total ledgers spanned by unresolved retention gaps. */
  ledgerGapSize?: number;
  /** True while any gap is still open or being backfilled. */
  historyIncomplete?: boolean;
}

function isGap(value: unknown): value is IndexerGap {
  const g = value as IndexerGap;
  return (
    typeof g === 'object' &&
    g !== null &&
    typeof g.gap_start === 'number' &&
    typeof g.gap_end === 'number' &&
    (g.status === 'open' || g.status === 'backfilling' || g.status === 'closed')
  );
}

async function handleGet(req: NextRequest) {
  const baseUrl =
    process.env.INDEXER_API_URL_INTERNAL ??
    process.env.NEXT_PUBLIC_INDEXER_API_URL;
  if (!baseUrl) {
    return NextResponse.json(
      { error: 'Indexer not configured' },
      { status: 503 },
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
      headers: outboundHeaders(req, baseUrl),
      signal: controller.signal,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    // The indexer returns 503 with `{ status: 'unhealthy', reason, gaps, ... }`
    // when a retention-window gap or poller outage makes it unhealthy (#1827).
    // Preserve that structured payload so callers can render the gap banner and
    // fail-safe contact verification instead of seeing a generic 502.
    const isUnhealthyPayload = !res.ok && data?.status === 'unhealthy';
    if (!res.ok && !isUnhealthyPayload) {
      return NextResponse.json(
        { error: 'Indexer unavailable' },
        { status: 502 },
      );
    }
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    const gaps = Array.isArray(data?.gaps) ? data.gaps.filter(isGap) : [];
    const historyIncomplete =
      data?.historyIncomplete === true ||
      gaps.some((g: IndexerGap) => g.status !== 'closed');
    const body: IndexerFreshness = {
      ...(typeof data?.status === 'string' ? { status: data.status } : {}),
      ...(typeof data?.reason === 'string' ? { reason: data.reason } : {}),
      lastLedger: num(data?.lastLedger),
      lastUpdated: num(data?.lastUpdated),
      ledgerLag: num(data?.ledgerLag),
      gaps,
      ...(typeof data?.ledgerGapSize === 'number'
        ? { ledgerGapSize: data.ledgerGapSize }
        : {}),
      historyIncomplete,
    };
    const response = NextResponse.json(body, {
      status: isUnhealthyPayload ? 503 : 200,
    });
    if (body.lastLedger !== null) {
      response.headers.set('X-Indexer-Last-Ledger', String(body.lastLedger));
    }
    if (body.lastUpdated !== null) {
      response.headers.set('X-Indexer-Last-Updated', String(body.lastUpdated));
    }
    return response;
  } catch {
    return NextResponse.json({ error: 'Indexer unavailable' }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

export const GET = withRouteTelemetry(handleGet, '/api/indexer/health');
