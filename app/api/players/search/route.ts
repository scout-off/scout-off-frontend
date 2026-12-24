import { NextRequest, NextResponse } from 'next/server';
import { apiError, ApiErrorCode } from '@/lib/apiErrors';
import {
  createClient,
  SEARCH_TIMEOUT_MS,
  upstreamStatus,
} from '@/lib/httpClient';
import { createRequestLogger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/getErrorMessage';
import { getClientIp, checkRateLimit } from '@/lib/rateLimit';
import { withOutboundSpan, withRouteTelemetry } from '@/lib/telemetry';

// Search names longer than this are likely abuse or mistake; never forward them.
const PLAYER_SEARCH_NAME_MAX = 100;

/**
 * GET /api/players/search?name=... (or ?q=...)&region=&position=&minLevel=&limit=&cursor=
 *
 * Thin, rate-limited proxy forwarding player search to the indexer's
 * server-side ranked `GET /players?q=...` endpoint (issue #1832).
 *
 * Rate limiting: max 20 searches per IP per 10 seconds via shared
 * `lib/rateLimit.ts`. When exceeded, responds with 429 Too Many Requests and
 * a `Retry-After` header so the UI's `SearchRateLimitedError` countdown keeps
 * working identically.
 */
const RATE_LIMIT = 20;
const WINDOW_MS = 10 * 1000;

const indexer = createClient({
  timeoutMs: SEARCH_TIMEOUT_MS,
  baseURL:
    process.env.INDEXER_API_URL_INTERNAL ??
    process.env.NEXT_PUBLIC_INDEXER_API_URL ??
    'http://localhost:3001',
  headers: { 'Content-Type': 'application/json' },
});

async function getPlayerSearch(req: NextRequest) {
  const log = createRequestLogger(req);
  const ip = getClientIp(req);

  const rl = await checkRateLimit(`players-search:${ip}`, {
    limit: RATE_LIMIT,
    windowMs: WINDOW_MS,
  });
  if (rl.limited) {
    log.warn('Rate limit exceeded', { ip });
    const retryAfter = rl.retryAfterSec ?? Math.ceil(WINDOW_MS / 1000);
    return apiError(
      ApiErrorCode.RATE_LIMITED,
      429,
      'Too many search requests. Please slow down.',
      undefined,
      { headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  const sp = req.nextUrl.searchParams;
  const queryText = sp.get('q') ?? sp.get('name') ?? '';

  if (queryText.length > PLAYER_SEARCH_NAME_MAX) {
    return apiError(
      ApiErrorCode.QUERY_TOO_LONG,
      400,
      `name must be at most ${PLAYER_SEARCH_NAME_MAX} characters`,
      { max: PLAYER_SEARCH_NAME_MAX },
    );
  }

  const params: Record<string, string> = {};
  if (queryText !== '') params.q = queryText;
  for (const key of ['region', 'position', 'minLevel', 'limit', 'cursor']) {
    const val = sp.get(key);
    if (val !== null && val !== '') params[key] = val;
  }

  try {
    // Issue #1832: player search is consolidated into the indexer's
    // GET /players?q= endpoint (normalized, accent-insensitive, ranked).
    // This route stays a thin proxy so rate limiting and the 429 UX remain.
    const res = await withOutboundSpan(
      'indexer.players.search',
      { dependency: 'indexer', operation: 'players.search' },
      () => indexer.get('/players', { params }),
    );
    const data = res.data as
      | { players?: unknown[]; nextCursor?: string | null; total?: number }
      | unknown[];

    // Return the paginated envelope when requested; otherwise return the ranked
    // `Player[]` array directly so existing `searchPlayersByName` callers keep
    // working without client-side re-filtering.
    if (sp.get('paginated') === '1') {
      return NextResponse.json(data);
    }
    const players = Array.isArray(data)
      ? data
      : Array.isArray(data?.players)
        ? data.players
        : [];
    return NextResponse.json(players);
  } catch (e: unknown) {
    const status = upstreamStatus(e);
    log.error('Player search proxy failed', {
      status,
      reason: getErrorMessage(e, 'Unknown error'),
    });
    return apiError(
      ApiErrorCode.UPSTREAM_FAILED,
      status,
      'Failed to search players',
    );
  }
}

export const GET = withRouteTelemetry(getPlayerSearch, '/api/players/search');
