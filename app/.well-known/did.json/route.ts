import { NextResponse } from 'next/server';
import { buildPublicDidDocument } from '@/lib/verifiableCredentials';

export const runtime = 'nodejs';

export async function GET() {
  try {
    return NextResponse.json(buildPublicDidDocument(), {
      headers: {
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'DID document is not configured' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
