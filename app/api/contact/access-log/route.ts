import { NextRequest } from 'next/server';
import { getSessionWallet } from '@/lib/session';
import { applyRateLimit, POLICIES } from '@/lib/rateLimitPolicies';
import {
  DEFAULT_ACCESS_LOG_LIMIT,
  MAX_ACCESS_LOG_LIMIT,
  loadContactAccessLog,
} from '@/lib/contactAccessLog';
import { isValidStellarAddress, normalizeStellarAddress } from '@/lib/stellar';
import { createRequestLogger } from '@/lib/logger';
import { privateJson } from '@/lib/httpResponses';

export const runtime = 'nodejs';

/**
 * GET /api/contact/access-log
 *
 * Returns a paginated list (newest first) of scouts who paid to unlock the
 * authenticated player's contact details (issue #1830).
 *
 * Strictly player-scoped and never public:
 *   - 401 when unauthenticated
 *   - 403 when `?playerId=` does not match the authenticated session wallet
 *   - `Cache-Control: private, no-store` via `privateJson`
 */
export async function GET(req: NextRequest) {
  const limited = await applyRateLimit(req, POLICIES.contactAccessLog);
  if (limited) return limited;

  const sessionWallet = getSessionWallet(req);
  if (!sessionWallet) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const normalizedSessionWallet = normalizeStellarAddress(sessionWallet);
  const requestedPlayerId = req.nextUrl.searchParams.get('playerId');

  if (requestedPlayerId !== null && requestedPlayerId.trim() !== '') {
    const normalizedRequested = normalizeStellarAddress(requestedPlayerId);
    if (!isValidStellarAddress(normalizedRequested)) {
      return privateJson(
        { error: 'playerId must be a valid Stellar public key (G...)' },
        { status: 400 },
      );
    }
    if (normalizedRequested !== normalizedSessionWallet) {
      return privateJson({ error: 'Forbidden' }, { status: 403 });
    }
  }

  const limitRaw = req.nextUrl.searchParams.get('limit');
  let limit = DEFAULT_ACCESS_LOG_LIMIT;
  if (limitRaw !== null && limitRaw.trim() !== '') {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return privateJson(
        { error: 'limit must be a positive integer' },
        { status: 400 },
      );
    }
    limit = Math.min(parsed, MAX_ACCESS_LOG_LIMIT);
  }

  const beforeRaw = req.nextUrl.searchParams.get('before');
  let before: number | undefined;
  if (beforeRaw !== null && beforeRaw.trim() !== '') {
    const parsed = Number(beforeRaw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return privateJson(
        { error: 'before must be a non-negative integer ledger cursor' },
        { status: 400 },
      );
    }
    before = parsed;
  }

  const log = createRequestLogger(req);
  try {
    const page = await loadContactAccessLog(normalizedSessionWallet, {
      limit,
      before,
    });
    return privateJson(page);
  } catch (err) {
    log.error('Failed to load contact access log', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return privateJson(
      { error: 'Contact access log is temporarily unavailable' },
      { status: 503 },
    );
  }
}
