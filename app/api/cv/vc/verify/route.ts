import { NextRequest, NextResponse } from 'next/server';
import { getMilestoneHistory } from '@/lib/contract';
import { applyRateLimit, POLICIES } from '@/lib/rateLimitPolicies';
import { verifyMilestoneCredential } from '@/lib/verifiableCredentials';
import type { Milestone } from '@/types';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  const limited = await applyRateLimit(req, POLICIES.cvVcVerify);
  if (limited) return limited;

  let credential: unknown;
  try {
    credential = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!verifyMilestoneCredential(credential)) {
    return NextResponse.json({
      signatureValid: false,
      onChainStatus: 'invalid',
    });
  }

  try {
    const milestones = (await getMilestoneHistory(
      credential.credentialSubject.playerId,
    )) as Milestone[];
    const active = milestones.some(
      (milestone) => milestone.id === credential.credentialSubject.milestoneId,
    );
    return NextResponse.json(
      {
        signatureValid: true,
        onChainStatus: active ? 'active' : 'revoked',
        playerId: credential.credentialSubject.playerId,
        milestoneId: credential.credentialSubject.milestoneId,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json(
      {
        signatureValid: true,
        onChainStatus: 'unavailable',
        code: 'CHAIN_STATUS_UNAVAILABLE',
      },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
}
