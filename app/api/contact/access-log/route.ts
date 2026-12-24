import { NextRequest } from 'next/server';
import { getPlayer } from '@/lib/contract';
import { fetchPlayerEvents } from '@/lib/indexerClient';
import { fetchScoutProfile } from '@/lib/api';
import { getSessionWallet } from '@/lib/session';
import { normalizeStellarAddress } from '@/lib/stellar';
import { getExplorerLedgerUrl, getExplorerTxUrl } from '@/lib/network';
import { privateJson } from '@/lib/httpResponses';
import { applyRateLimit, POLICIES } from '@/lib/rateLimitPolicies';
import { createRequestLogger } from '@/lib/logger';
import type { Player } from '@/types';

export const runtime = 'nodejs';
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export async function GET(req: NextRequest) {
  const limited = await applyRateLimit(req, POLICIES.contactAccessLog);
  if (limited) return limited;

  const wallet = getSessionWallet(req);
  if (!wallet) return privateJson({ error: 'Unauthorized' }, { status: 401 });

  const playerId = req.nextUrl.searchParams.get('playerId');
  if (!playerId || playerId.length > 128) {
    return privateJson({ error: 'Invalid playerId' }, { status: 400 });
  }
  const rawLimit = req.nextUrl.searchParams.get('limit');
  const limit = rawLimit === null ? DEFAULT_PAGE_SIZE : Number(rawLimit);
  const rawBefore = req.nextUrl.searchParams.get('before');
  const before = rawBefore === null ? undefined : Number(rawBefore);
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    (!Number.isInteger(before) && before !== undefined)
  ) {
    return privateJson(
      { error: 'Invalid pagination parameters' },
      { status: 400 },
    );
  }

  try {
    const player = (await getPlayer(playerId)) as Player;
    if (
      normalizeStellarAddress(player.wallet) !== normalizeStellarAddress(wallet)
    ) {
      return privateJson({ error: 'Forbidden' }, { status: 403 });
    }

    const page = await fetchPlayerEvents(playerId, {
      type: 'player_contacted',
      limit: Math.min(limit, MAX_PAGE_SIZE),
      before,
    });
    const logger = createRequestLogger(req);
    const scouts = Array.from(
      new Set(
        page.events
          .map((event) => event.scout)
          .filter((scout): scout is string => typeof scout === 'string'),
      ),
    );
    const profiles = await Promise.all(
      scouts.map(async (scout) => {
        try {
          const profile = await fetchScoutProfile(scout);
          return [
            scout,
            {
              name:
                typeof profile?.name === 'string' && profile.name.trim()
                  ? profile.name.trim()
                  : null,
              organisation:
                typeof profile?.organisation === 'string' &&
                profile.organisation.trim()
                  ? profile.organisation.trim()
                  : null,
            },
          ] as const;
        } catch (error) {
          logger.warn('Scout profile lookup failed for contact access log', {
            reason: error instanceof Error ? error.message : 'Unknown error',
          });
          return [scout, { name: null, organisation: null }] as const;
        }
      }),
    );
    const scoutProfiles = new Map(profiles);

    return privateJson({
      events: page.events
        .filter((event) => event.type === 'player_contacted' && event.scout)
        .map((event) => {
          const txHash =
            typeof event.data.tx_hash === 'string'
              ? event.data.tx_hash
              : typeof event.data.transaction_hash === 'string'
                ? event.data.transaction_hash
                : null;
          return {
            id: event.id,
            scoutWallet: event.scout!,
            scoutName: scoutProfiles.get(event.scout!)?.name ?? null,
            organisation: scoutProfiles.get(event.scout!)?.organisation ?? null,
            timestamp: event.timestamp,
            ledger: event.ledger,
            explorerUrl: txHash
              ? getExplorerTxUrl(txHash)
              : getExplorerLedgerUrl(event.ledger),
            threadId:
              typeof event.data.thread_id === 'string'
                ? event.data.thread_id
                : null,
          };
        }),
      nextCursor: page.nextCursor,
    });
  } catch {
    return privateJson(
      { error: 'Unable to load contact access history' },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
}
