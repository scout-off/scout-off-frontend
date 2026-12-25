import { NextRequest, NextResponse } from 'next/server';
import { createRequestLogger } from '@/lib/logger';
import { applyRateLimit, POLICIES } from '@/lib/rateLimitPolicies';
import {
  RegionWaitlistStore,
  WAITLIST_EMAIL_MAX_LENGTH,
  WAITLIST_REGION_MAX_LENGTH,
} from '@/lib/regionWaitlistStore';

export const runtime = 'nodejs';

/** Deliberately permissive: the real check is that we can reply to it. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * This route reads no session cookie, so `privateJson` (which exists to stop
 * per-user responses being cached) does not apply — plain JSON with
 * `no-store` is enough for a public, unauthenticated endpoint.
 */
function json<T>(body: T, init?: ResponseInit): NextResponse<T> {
  const res = NextResponse.json(body, init);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

/**
 * POST /api/waitlist
 *
 * "Coming soon" waitlist signup for regions the platform does not actively
 * support yet (issue #640). Body: `{ email, region }`.
 *
 * Unauthenticated by design — the whole point is to give people who cannot
 * use the platform yet a way to raise their hand. Responses:
 *   201 `{ success: true, message }`  — newly added
 *   200 `{ success: true, alreadyRegistered: true, message }` — repeat signup
 *   400 `{ error }`                    — missing/invalid email or region
 *   429                                — rate limited (see POLICIES.regionWaitlist)
 */
export async function POST(req: NextRequest) {
  const limited = await applyRateLimit(req, POLICIES.regionWaitlist);
  if (limited) return limited;

  const log = createRequestLogger(req);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { email, region } = body as Record<string, unknown>;

  if (typeof email !== 'string' || email.trim().length === 0) {
    return json({ error: 'email must be a non-empty string' }, { status: 400 });
  }
  const trimmedEmail = email.trim();
  if (
    trimmedEmail.length > WAITLIST_EMAIL_MAX_LENGTH ||
    !EMAIL_PATTERN.test(trimmedEmail)
  ) {
    return json(
      { error: 'Please enter a valid email address.' },
      { status: 400 },
    );
  }

  if (typeof region !== 'string' || region.trim().length === 0) {
    return json({ error: 'region must be a non-empty string' }, { status: 400 });
  }
  const trimmedRegion = region.trim();
  if (trimmedRegion.length > WAITLIST_REGION_MAX_LENGTH) {
    return json(
      {
        error: `region must be at most ${WAITLIST_REGION_MAX_LENGTH} characters`,
      },
      { status: 400 },
    );
  }

  try {
    const { created } = RegionWaitlistStore.getInstance().add(
      trimmedEmail,
      trimmedRegion,
    );

    if (!created) {
      return json(
        {
          success: true,
          alreadyRegistered: true,
          message: "You're already on the waitlist for this region.",
        },
        { status: 200 },
      );
    }

    log.info('Region waitlist signup', { region: trimmedRegion });
    return json(
      {
        success: true,
        message: "You're on the list! We'll email you when we launch here.",
      },
      { status: 201 },
    );
  } catch (err) {
    log.error('Failed to record region waitlist signup', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return json(
      { error: 'Failed to join the waitlist. Please try again.' },
      { status: 500 },
    );
  }
}
