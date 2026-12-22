import { NextRequest, NextResponse } from 'next/server';
import { getMilestoneHistory } from '@/lib/contract';
import type { Milestone } from '@/types';
import { applyRateLimit, POLICIES } from '@/lib/rateLimitPolicies';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const limited = await applyRateLimit(req, POLICIES.cvVcStatus);
  if (limited) return limited;

  const playerId = req.nextUrl.searchParams.get('playerId');
  const milestoneId = req.nextUrl.searchParams.get('milestoneId');
  if (!playerId || !milestoneId) {
    return NextResponse.json(
      { error: 'Invalid status request' },
      { status: 400 },
    );
  }
  try {
    const milestones = (await getMilestoneHistory(playerId)) as Milestone[];
    return NextResponse.json(
      {
        id: `https://scoutoff.app/api/cv/vc/status?playerId=${encodeURIComponent(playerId)}&milestoneId=${encodeURIComponent(milestoneId)}`,
        type: 'OnChainMilestoneStatus',
        status: milestones.some((milestone) => milestone.id === milestoneId)
          ? 'active'
          : 'revoked',
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json(
      { error: 'On-chain status is currently unavailable' },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
}
