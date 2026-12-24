import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  locales,
  defaultLocale,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
  LOCALE_LIKE_SEGMENT,
  resolveSupportedLocale,
} from '@/lib/locales';
import { negotiateLocale } from '@/lib/negotiateLocale';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
// Edge-safe policy table (rateLimitPolicies itself imports the session store).
import { POLICIES, type RateLimitPolicy } from '@/lib/rateLimitPolicyRegistry';
import { ApiErrorCode } from '@/lib/apiErrorCodes';
import { buildCsp, buildReportOnlyCsp } from '@/lib/csp';
import { normaliseAdminPath } from '@/lib/adminRoutePath';

function getLocale(request: NextRequest): string {
  const cookieLocale = request.cookies.get(LOCALE_COOKIE)?.value;
  if (cookieLocale && locales.includes(cookieLocale)) {
    return cookieLocale;
  }

  return negotiateLocale(
    request.headers.get('accept-language'),
    locales,
    defaultLocale,
  );
}

/**
 * Resolve the admin rate-limit policy for a normalised route template.
 *
 * The concrete limit numbers live in the central registry
 * (`lib/rateLimitPolicies.ts`) so admin throttling is no longer bespoke to
 * this file (issue #1665). The `normaliseAdminPath` bucket protection from
 * #1494 is preserved by keying on the normalised template.
 */
function getAdminPolicy(routeTemplate: string): RateLimitPolicy {
  if (
    routeTemplate === '/api/admin/health' ||
    routeTemplate === '/api/admin/config-status'
  ) {
    return POLICIES.adminDiagnostics;
  }
  if (routeTemplate === '/api/admin/audit-log/reconcile') {
    return POLICIES.adminReconcile;
  }
  if (routeTemplate === '/api/admin/fraud-flags') {
    return POLICIES.adminFraudEvaluation;
  }
  return POLICIES.adminDefault;
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Generate a per-request nonce for CSP. crypto.randomUUID() is available
  // in the Edge runtime used by Next.js middleware.
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp({ nonce });
  const reportOnlyCsp = buildReportOnlyCsp({ nonce });
  const setCspHeaders = (response: NextResponse) => {
    response.headers.set('Content-Security-Policy', csp);
    if (reportOnlyCsp) {
      response.headers.set(
        'Content-Security-Policy-Report-Only',
        reportOnlyCsp,
      );
    }
  };

  // Admin API routes (including the bare `/api/admin` path) are JSON endpoints:
  // they must never fall through to the locale redirect below, which would
  // 307 them to `/{locale}/api/admin/*` and break every admin dashboard
  // (issue #1836).
  const isAdminApi =
    pathname === '/api/admin' || pathname.startsWith('/api/admin/');

  if (isAdminApi) {
    // Normalise the pathname so dynamic segments (wallet addresses, UUIDs,
    // numeric IDs) are collapsed to [id] before building the bucket key —
    // preventing callers from bypassing the limit by varying path params
    // (issue #1494).
    const routeTemplate = normaliseAdminPath(pathname);
    const policy = getAdminPolicy(routeTemplate);
    const result = await checkRateLimit(
      `admin-api:${routeTemplate}:${getClientIp(request)}`,
      {
        limit: policy.limit,
        windowMs: policy.windowMs,
        onStoreUnavailable: policy.onStoreUnavailable,
        degradedLimit: policy.degradedLimit,
      },
    );

    if (result.unavailable) {
      return NextResponse.json(
        {
          error: {
            code: ApiErrorCode.RATE_LIMIT_UNAVAILABLE,
            message:
              'Rate limiting service is temporarily unavailable. Please try again shortly.',
          },
        },
        {
          status: 503,
          headers: {
            'Retry-After': String(result.retryAfterSec ?? 5),
          },
        },
      );
    }

    if (result.limited) {
      return NextResponse.json(
        {
          type: 'about:blank',
          title: 'Too Many Requests',
          status: 429,
          detail:
            'Admin request rate limit exceeded. Please try again shortly.',
        },
        {
          status: 429,
          headers: {
            'Content-Type': 'application/problem+json',
            'Retry-After': String(result.retryAfterSec ?? 60),
          },
        },
      );
    }

    // Pass through untouched: no locale redirect, no NEXT_LOCALE cookie and no
    // HTML-oriented CSP/nonce headers on JSON responses (issue #1836).
    return NextResponse.next();
  }

  const pathnameHasLocale = locales.some(
    (locale) => pathname.startsWith(`/${locale}/`) || pathname === `/${locale}`,
  );

  // Shared header mutations: stamp the nonce so app/layout.tsx can read it
  // via headers() and apply it to the no-flash theme script.
  //
  // The CSP header MUST also be set on the forwarded request headers (not
  // just the response). Next.js only stamps its own framework/RSC inline
  // scripts (`self.__next_f.push(...)`) with a nonce when it can read one
  // from the request's Content-Security-Policy header. Without this, those
  // scripts are blocked by the very policy the same request sends back
  // (issue #1664).
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('x-pathname', pathname);
  requestHeaders.set('Content-Security-Policy', csp);

  if (pathnameHasLocale) {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    setCspHeaders(response);
    return response;
  }

  const locale = getLocale(request);
  // Clone nextUrl rather than resolving a new path against request.url so
  // the query string (e.g. ?ref= referral codes) survives the redirect.
  const url = request.nextUrl.clone();

  // A first segment that looks like a locale tag but isn't an exact match
  // (/EN/scout, /fr-FR/scout, /de/scout) must be normalised or replaced
  // rather than prefixed — otherwise /de/scout becomes /en/de/scout, a 404
  // (#1687).
  const firstSegment = pathname.split('/')[1] ?? '';
  if (firstSegment && LOCALE_LIKE_SEGMENT.test(firstSegment)) {
    const rest = pathname.slice(firstSegment.length + 1);
    const supported = resolveSupportedLocale(firstSegment);
    if (supported) {
      // Case / region normalisation: /EN/scout, /fr-FR/scout -> /fr/scout
      url.pathname = `/${supported}${rest}`;
      return NextResponse.redirect(url, 301);
    }
    // Unsupported locale-like prefix: replace it with the negotiated locale.
    url.pathname = `/${locale}${rest}`;
    return NextResponse.redirect(url, 307);
  }

  url.pathname = `/${locale}${pathname}`;
  const response = NextResponse.redirect(url);

  response.cookies.set(LOCALE_COOKIE, locale, {
    path: '/',
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: 'lax',
  });
  setCspHeaders(response);
  return response;
}

export const config = {
  matcher: [
    '/api/admin/:path*',
    '/((?!api|_next/static|_next/image|favicon.ico|icons).*)',
  ],
};
