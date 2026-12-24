import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { getMilestoneHistory, getPlayer } from '@/lib/contract';
import { fetchPlayerEvents } from '@/lib/indexerClient';
import { getSessionWallet } from '@/lib/session';
import { normalizeStellarAddress } from '@/lib/stellar';
import { privateJson } from '@/lib/httpResponses';
import { applyRateLimit, POLICIES } from '@/lib/rateLimitPolicies';
import { createMilestoneCredential } from '@/lib/verifiableCredentials';
import type { Milestone, Player } from '@/types';

export const runtime = 'nodejs';

const MAX_INDEXER_PAGES = 10;

async function getActiveApprovals(
  playerId: string,
): Promise<Map<string, string | undefined>> {
  const newestFirst: Array<{ type: string; data: Record<string, unknown> }> =
    [];
  let before: number | undefined;
  let exhausted = false;
  for (let page = 0; page < MAX_INDEXER_PAGES; page++) {
    const result = await fetchPlayerEvents(playerId, {
      limit: 200,
      before,
    });
    newestFirst.push(...result.events);
    if (result.nextCursor === null) {
      exhausted = true;
      break;
    }
    before = result.nextCursor;
  }
  if (!exhausted)
    throw new Error('Milestone event history exceeds verification limit');

  const active = new Map<string, string | undefined>();
  for (const event of newestFirst.reverse()) {
    const milestoneId = event.data.milestone_id;
    if (typeof milestoneId !== 'string') continue;
    if (event.type === 'milestone_approved') {
      active.set(
        milestoneId,
        typeof event.data.tx_hash === 'string' ? event.data.tx_hash : undefined,
      );
    }
    if (event.type === 'milestone_revoked') active.delete(milestoneId);
  }
  return active;
}

export async function POST(req: NextRequest) {
  const limited = await applyRateLimit(req, POLICIES.cvVc);
  if (limited) return limited;

  const wallet = getSessionWallet(req);
  if (!wallet) return privateJson({ error: 'Unauthorized' }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return privateJson({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const input = body as { playerId?: unknown; consent?: unknown } | null;
  if (
    !input ||
    typeof input.playerId !== 'string' ||
    input.playerId.length === 0 ||
    input.consent !== true
  ) {
    return privateJson(
      { error: 'playerId and explicit consent are required' },
      { status: 400 },
    );
  }

  try {
    const player = (await getPlayer(input.playerId)) as Player;
    if (
      normalizeStellarAddress(player.wallet) !== normalizeStellarAddress(wallet)
    ) {
      return privateJson({ error: 'Forbidden' }, { status: 403 });
    }

    const milestones = (await getMilestoneHistory(
      input.playerId,
    )) as Milestone[];
    const activeEvents = await getActiveApprovals(input.playerId);
    const credentials = milestones.map((milestone) => {
      if (!activeEvents.has(milestone.id)) {
        throw new Error('Milestone approval is not confirmed by the indexer');
      }
      return createMilestoneCredential({
        id: randomUUID(),
        playerId: input.playerId as string,
        wallet: player.wallet,
        milestone,
        onChainTransactionHash: activeEvents.get(milestone.id),
      });
    });
    return privateJson({ credentials });
  } catch {
    return privateJson(
      { error: 'Unable to verify approved milestones for export.' },
      { status: 503 },
    );
  }
}
