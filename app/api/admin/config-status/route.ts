import { NextRequest } from 'next/server';
import { requireAdminWallet } from '@/lib/adminAuth';
import { getSessionWallet } from '@/lib/session';
import { privateJson } from '@/lib/httpResponses';
import { ENV_MANIFEST, isRequiredInProduction } from '@/lib/envManifest';
import { runPinningProviderChecks } from '@/lib/healthChecks';

// Driven by lib/envManifest.ts (issue #1327). Only reports presence — never
// return secret values.
export async function GET(req: NextRequest) {
  if (!requireAdminWallet(req)) {
    return getSessionWallet(req)
      ? privateJson({ error: 'Forbidden' }, { status: 403 })
      : privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const result = ENV_MANIFEST.map((v) => {
    const value = process.env[v.name];
    const present = typeof value === 'string' && value.trim().length > 0;
    return {
      name: v.name,
      required: isRequiredInProduction(v),
      secret: v.secret,
      present,
    };
  });

  const siteKeySet = Boolean(
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim(),
  );
  const secretSet = Boolean(process.env.TURNSTILE_SECRET_KEY?.trim());
  // Both set or both unset is consistent; a mismatch means the widget renders
  // without server verification, or the server verifies without a widget.
  const turnstile = {
    configured: siteKeySet && secretSet,
    mismatched: siteKeySet !== secretSet,
  };

  const pinning = Object.entries(await runPinningProviderChecks()).map(
    ([provider, check]) => ({
      name: `PINNING: ${provider}`,
      required: false,
      secret: false,
      present: check.status === 'ok',
      pinning: { status: check.status, error: check.error },
    }),
  );
  const redisUrlSet = Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim());
  const redisTokenSet = Boolean(process.env.UPSTASH_REDIS_REST_TOKEN?.trim());
  const redisConfigured = redisUrlSet && redisTokenSet;
  const isProd = process.env.NODE_ENV === 'production';
  // Production without Redis leaves security-critical routes failing closed
  // (503) and other routes degraded to per-instance memory (#1831).
  const rateLimitRedis = {
    configured: redisConfigured,
    partial: redisUrlSet !== redisTokenSet,
    productionWithoutRedis: isProd && !redisConfigured,
  };

  // Appended as extra rows so the existing array response shape is unchanged.
  return privateJson([
    ...result,
    {
      name: 'TURNSTILE',
      required: false,
      secret: false,
      present: !turnstile.mismatched,
      turnstile,
    },
    ...pinning,
    {
      name: 'RATE_LIMIT_REDIS',
      required: isProd,
      secret: false,
      present: redisConfigured || (!isProd && !rateLimitRedis.partial),
      rateLimitRedis,
    },
  ]);
}
